// fmweb-managed: runtime template v27. Durable hosted submission claims.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { IntakeOutcome } from './intake-submission';

const receiptPattern = /^fm-\d{1,80}$/;
type Entry = { fingerprint: string; receipt?: string };

export class HostedIntakeLedger {
  constructor(
    private readonly root: string,
    private readonly scope: readonly string[]
  ) {}

  async submit(
    id: string,
    fingerprint: string,
    admit: () => IntakeOutcome | undefined,
    create: () => Promise<IntakeOutcome>
  ): Promise<IntakeOutcome> {
    let directory: string;
    let file: string;
    try {
      directory = await this.directory();
      const key = createHash('sha256').update(JSON.stringify([...this.scope, id.toLowerCase()])).digest('hex');
      file = path.join(directory, key + '.json');
      const prior = await this.read(file);
      if (prior) return this.replay(prior, fingerprint);
      const refusal = admit();
      if (refusal) return refusal;
      try {
        await this.write(file, { fingerprint });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const concurrent = await this.read(file);
        return concurrent ? this.replay(concurrent, fingerprint) : { status: 'uncertain' };
      }
      // The claim must survive before the network request is dispatched.
      await this.syncDirectory(directory);
    } catch {
      // The state may contain an earlier commit. Preserve the caller's attempt ID.
      return { status: 'uncertain' };
    }

    try {
      const result = await create();
      if (result.status === 'accepted' && receiptPattern.test(result.receipt)) {
        const temporary = path.join(directory, '.' + randomUUID() + '.tmp');
        try {
          await this.write(temporary, { fingerprint, receipt: result.receipt });
          await rename(temporary, file);
          await this.syncDirectory(directory);
        } finally {
          await rm(temporary, { force: true });
        }
        return result;
      }
      if (result.status === 'rejected' || result.status === 'unavailable') {
        // The adapter only returns these for definitive refusals. A lost reply leaves the claim.
        await rm(file);
        await this.syncDirectory(directory);
        return result;
      }
    } catch {
      // A dispatched write with an unknown outcome must never be attempted again.
    }
    return { status: 'uncertain' };
  }

  private replay(entry: Entry, fingerprint: string): IntakeOutcome {
    if (entry.fingerprint !== fingerprint) return { status: 'conflict' };
    return entry.receipt
      ? { status: 'accepted', receipt: entry.receipt, replayed: true }
      : { status: 'uncertain' };
  }

  private async directory(): Promise<string> {
    if (!path.isAbsolute(this.root)) throw new Error('Intake state needs an absolute directory.');
    const parent = await realpath(path.dirname(this.root));
    const directory = path.join(parent, path.basename(this.root));
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const info = await lstat(directory);
    if (!info.isDirectory() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) {
      throw new Error('Intake state needs a private directory.');
    }
    await this.syncDirectory(parent);
    return directory;
  }

  private async read(file: string): Promise<Entry | undefined> {
    let handle;
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.nlink !== 1) throw new Error('Invalid intake claim.');
      handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== info.ino || opened.dev !== info.dev) {
        throw new Error('Invalid intake claim.');
      }
      const data = Buffer.alloc(513);
      const { bytesRead } = await handle.read(data, 0, data.length, 0);
      if (bytesRead === data.length) throw new Error('Invalid intake claim.');
      // A concurrent or interrupted claim can be incomplete. Refuse before making a write.
      const entry = JSON.parse(data.subarray(0, bytesRead).toString('utf8')) as Entry;
      if (!entry || typeof entry.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(entry.fingerprint) ||
          (entry.receipt !== undefined && (typeof entry.receipt !== 'string' || !receiptPattern.test(entry.receipt)))) {
        throw new Error('Invalid intake claim.');
      }
      return entry;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    } finally {
      await handle?.close();
    }
  }

  private async write(file: string, entry: Entry): Promise<void> {
    const handle = await open(file, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(entry));
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  private async syncDirectory(directory: string): Promise<void> {
    // Windows does not expose directory fsync through Node. Claim files are still flushed.
    if (process.platform === 'win32') return;
    const handle = await open(directory, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}
