import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { appendFile, mkdir, stat } from 'node:fs/promises';
import * as https from 'node:https';
import { homedir } from 'node:os';
import path from 'node:path';

import { displayText } from '../ai/aiText';
import { tarFiles, type HostedPackage } from './portalPackage';

/** A Linux server the user can already sign in to with an SSH key. */
export interface ServerTarget {
  host: string;
  port: number;
  user: string;
  /** Absolute path to a private key. Without it, ssh uses its own defaults and agent. */
  keyPath?: string;
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type RunCommand = (
  file: string,
  args: string[],
  options: { input?: Buffer; timeoutMs: number; signal?: AbortSignal }
) => Promise<CommandResult>;

export interface SiteProbe {
  status?: number;
  body?: string;
  /** Node's error code when there was no answer. */
  error?: string;
}

/** What the user can fix, in one or two sentences. */
export class PublishError extends Error {
  public constructor(
    message: string,
    public readonly log?: string
  ) {
    super(message);
    this.name = 'PublishError';
  }
}

const OUTPUT_LIMIT = 256 * 1024;
const KEEP_RELEASES = 5;

/** Only what ssh needs. The project folder is never the working folder or on the search path. */
function sshEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'PATH',
    'Path',
    'HOME',
    'USER',
    'LOGNAME',
    'USERNAME',
    'USERPROFILE',
    'SystemRoot',
    'SYSTEMROOT',
    'ProgramData',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'SSH_AUTH_SOCK'
  ]) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  return env;
}

export const runCommand: RunCommand = (file, args, { input, timeoutMs, signal }) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: homedir(),
      env: sshEnv(process.env),
      windowsHide: true,
      shell: false,
      timeout: timeoutMs,
      signal
    });
    let stdout = '';
    let stderr = '';
    const keep = (text: string, chunk: Buffer) => (text + chunk.toString()).slice(-OUTPUT_LIMIT);
    child.stdout.on('data', (chunk: Buffer) => (stdout = keep(stdout, chunk)));
    child.stderr.on('data', (chunk: Buffer) => (stderr = keep(stderr, chunk)));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    // The far side may stop reading early; its exit code says why.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });

/** One HTTPS read with normal certificate checks. */
export const probeSite = (url: string): Promise<SiteProbe> =>
  new Promise((resolve) => {
    const request = https.get(url, { timeout: 10_000, agent: false }, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => {
        if (body.length < 4096) body += chunk.toString();
      });
      response.on('end', () => resolve({ status: response.statusCode, body }));
      response.on('error', () => resolve({ error: 'READ' }));
    });
    request.on('timeout', () => request.destroy(Object.assign(new Error(), { code: 'ETIMEDOUT' })));
    request.on('error', (error: NodeJS.ErrnoException) =>
      resolve({ error: error.code ?? 'UNKNOWN' })
    );
  });

export function serverTarget(value: {
  host?: unknown;
  port?: unknown;
  user?: unknown;
  keyPath?: unknown;
}): ServerTarget {
  const host = typeof value.host === 'string' ? value.host.trim() : '';
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9.:_-]{0,252})$/.test(host)) {
    throw new Error('Enter the server address, for example 203.0.113.10 or server.example.com.');
  }
  const user = typeof value.user === 'string' ? value.user.trim() : '';
  if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/.test(user)) {
    throw new Error('Enter the name you sign in to the server with, for example ubuntu or root.');
  }
  const port = value.port === undefined || value.port === '' ? 22 : Number(value.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Enter a port number from 1 to 65535. Most servers use 22.');
  }
  let keyPath = typeof value.keyPath === 'string' ? value.keyPath.trim() : '';
  if (keyPath.startsWith('~/')) keyPath = path.join(homedir(), keyPath.slice(2));
  // eslint-disable-next-line no-control-regex
  if (keyPath && (!path.isAbsolute(keyPath) || /["\u0000-\u001f]/.test(keyPath))) {
    throw new Error('Choose the key file, or leave it empty to use your usual key.');
  }
  return { host, port, user, ...(keyPath ? { keyPath } : {}) };
}

/** Runs in the server's own shell. Scripts are constants; only checked words are added to them. */
function remoteCommand(script: string, ...words: string[]): string {
  if (script.includes("'") || words.some((word) => !/^[a-z0-9_-]+$/.test(word))) {
    throw new Error('Unsafe server command.');
  }
  return `sh -c '${script}' fmweb ${words.join(' ')}`;
}

const HOME_DIR = 'd="$HOME/fmweb/$1"';

const INSPECT = `${HOME_DIR}
command -v docker >/dev/null 2>&1 || { echo docker=missing; exit 0; }
docker info >/dev/null 2>&1 || { echo docker=refused; exit 0; }
echo "docker=$(docker version --format "{{.Server.Version}}")"
docker compose version >/dev/null 2>&1 || { echo compose=missing; exit 0; }
echo compose=ok
echo "disk=$(df -Pk "$HOME" | tail -n 1 | tr -s " " | cut -d " " -f 4)"
[ -f "$d/portal.env" ] && echo settings=yes
[ -s "$d/history" ] && echo "active=$(head -n 1 "$d/history")"
if [ -z "$(docker ps -q --filter "label=com.docker.compose.project=fmweb-$1" --filter "label=com.docker.compose.service=web")" ]; then
  { ss -ltnH 2>/dev/null || netstat -ltn 2>/dev/null; } | grep -Eq "[:.](80|443)[[:space:]]" && echo ports=busy
fi
exit 0`;

const UPLOAD = `set -eu
${HOME_DIR}
r="$d/releases/$2"
umask 022
mkdir -p "$d/releases"
chmod 700 "$d"
if [ -d "$r" ]; then cat >/dev/null; exit 0; fi
rm -rf "$r.part"
mkdir "$r.part"
tar -xf - -C "$r.part"
mv "$r.part" "$r"`;

const SETTINGS = `set -eu
${HOME_DIR}
umask 077
mkdir -p "$d"
cat >"$d/portal.env.new"
chmod 600 "$d/portal.env.new"
if [ -f "$d/portal.env" ]; then cp -p "$d/portal.env" "$d/portal.env.previous"; fi
mv "$d/portal.env.new" "$d/portal.env"`;

const RESTORE_SETTINGS = `${HOME_DIR}
[ -f "$d/portal.env.previous" ] && mv "$d/portal.env.previous" "$d/portal.env"
exit 0`;

const BUILD = `set -eu
${HOME_DIR}
cd "$d/releases/$2"
docker compose pull --quiet web 2>&1
docker compose build portal 2>&1`;

const CHECK = `set -eu
${HOME_DIR}
cd "$d/releases/$2"
docker compose run --rm --no-deps -T -v "$PWD/check-filemaker.mjs:/tmp/check-filemaker.mjs:ro" portal node /tmp/check-filemaker.mjs 2>/dev/null </dev/null`;

const START = `set -eu
${HOME_DIR}
cd "$d/releases/$2"
docker compose up -d --no-build --remove-orphans --wait --wait-timeout 150 2>&1`;

const STOP = `${HOME_DIR}
cd "$d/releases/$2" && docker compose down 2>&1`;

const LOGS = `${HOME_DIR}
cd "$d/releases/$2" && docker compose logs --no-color --no-log-prefix --tail 15 portal 2>&1`;

/** The newest entry is live. Older ones stay for undo; anything past the limit is removed. */
const RECORD = `set -eu
${HOME_DIR}
cd "$d"
touch history
{ echo "$2"; grep -vx "$2" history || true; } | head -n ${KEEP_RELEASES} >history.new
mv history.new history
rm -f portal.env.previous
for r in releases/*; do
  t="\${r#releases/}"
  grep -qx "$t" history && continue
  rm -rf "releases/$t"
  docker image rm "fmweb-$1:$t" >/dev/null 2>&1 || true
done`;

const FORGET = `set -eu
${HOME_DIR}
cd "$d"
grep -vx "$2" history >history.new || true
mv history.new history`;

const PREVIOUS = `${HOME_DIR}
sed -n 2p "$d/history" 2>/dev/null
exit 0`;

export interface PublishRequest {
  target: ServerTarget;
  site: string;
  address: string;
  formId: string;
  release: HostedPackage & { version: string };
  /** The private settings to send. Leave out to keep the ones already on the server. */
  settings?: Buffer;
  /** Values that must never appear in a message. */
  secrets?: string[];
}

export interface PublisherOptions {
  /** Where servers the user accepted are remembered. */
  knownHostsFile: string;
  run?: RunCommand;
  probe?: (url: string) => Promise<SiteProbe>;
  resolve?: (host: string) => Promise<string[]>;
  confirmHost: (host: string, fingerprints: string[]) => Promise<boolean>;
  progress: (step: string) => void;
  signal?: AbortSignal;
  waitMs?: number;
  attempts?: number;
}

const tagPattern = /^[1-9]\d{0,15}-[a-f0-9]{12}$/;

/** Publishes a prepared release to one Linux server over the computer's own ssh. */
export class PortalPublisher {
  private readonly run: RunCommand;
  private readonly probe: (url: string) => Promise<SiteProbe>;
  private readonly resolveHost: (host: string) => Promise<string[]>;

  public constructor(private readonly options: PublisherOptions) {
    this.run = options.run ?? runCommand;
    this.probe = options.probe ?? probeSite;
    this.resolveHost =
      options.resolve ??
      (async (host) => (await lookup(host, { all: true })).map((entry) => entry.address));
  }

  /** Finds a wrong address or a server that is not ready before anything is prepared or sent. */
  public async inspect(
    target: ServerTarget,
    site: string,
    address: string,
    sendsSettings: boolean
  ): Promise<Map<string, string>> {
    this.options.progress('Checking the web address');
    await this.checkAddress(address, target);
    this.options.progress('Checking the server');
    const server = await this.checkServer(target, site);
    if (!sendsSettings && !server.has('settings')) {
      throw new PublishError(
        'This server does not have the website’s FileMaker sign-in yet. Select “Change the sign-in the website uses”, enter it and publish again.'
      );
    }
    return server;
  }

  public async publish(request: PublishRequest): Promise<{ url: string }> {
    const { target, site, address, release } = request;
    const { progress } = this.options;
    const redact = (text: string) =>
      (request.secrets ?? [])
        .filter(Boolean)
        .reduce((result, secret) => result.split(secret).join('[hidden]'), text);

    const server = await this.inspect(target, site, address, Boolean(request.settings));
    const previous = server.get('active');

    progress('Sending the website');
    await this.remote(target, UPLOAD, [site, release.tag], {
      input: tarFiles(release.files),
      timeoutMs: 300_000,
      failure: 'The website files could not be sent to the server.'
    });
    if (request.settings) {
      await this.remote(target, SETTINGS, [site], {
        input: request.settings,
        failure: 'The FileMaker sign-in could not be saved on the server.'
      });
    }
    const restoreSettings = async () => {
      if (request.settings) await this.tryRemote(target, RESTORE_SETTINGS, [site]);
    };
    try {
      progress('Building the website (the first time takes a few minutes)');
      await this.remote(target, BUILD, [site, release.tag], {
        timeoutMs: 1_800_000,
        failure:
          'The website could not be built on the server. Check that it has at least 2 GB of memory and 5 GB of free disk space.'
      });
      progress('Checking that the server can reach FileMaker');
      await this.checkFileMaker(target, site, release.tag);
    } catch (error) {
      // Nothing was switched over yet, so the running website is untouched.
      await restoreSettings();
      throw error;
    }

    progress('Starting the website');
    let failure: PublishError | undefined;
    try {
      await this.remote(target, START, [site, release.tag], {
        timeoutMs: 300_000,
        failure: 'The website did not start.'
      });
      progress('Checking the website from here');
      await this.checkSite(address, release.version, request.formId, target);
      await this.remote(target, RECORD, [site, release.tag], {
        failure: 'The website is online, but the server could not save its publishing history.'
      });
      return { url: `https://${address}/intake/${request.formId}` };
    } catch (error) {
      failure =
        error instanceof PublishError ? error : new PublishError('The website check failed.');
    }

    // Log lines are shown only when every private value they could hold is known here.
    const log = request.settings
      ? redact(
          [failure.log, (await this.tryRemote(target, LOGS, [site, release.tag]))?.stdout]
            .filter(Boolean)
            .join('\n')
        )
      : undefined;
    await restoreSettings();
    if (previous && tagPattern.test(previous)) {
      progress('Returning to the previous version');
      const restored = await this.tryRemote(target, START, [site, previous], 300_000);
      const back = restored?.code === 0;
      throw new PublishError(
        `${failure.message} ${
          back
            ? 'The previous version is running again.'
            : 'The previous version could not be restarted. Sign in to the server to check it.'
        }`,
        log
      );
    }
    await this.tryRemote(target, STOP, [site, release.tag]);
    throw new PublishError(`${failure.message} The new website was stopped.`, log);
  }

  /** Returns to the version before the live one. */
  public async undo(
    target: ServerTarget,
    site: string,
    address: string
  ): Promise<{ version: string }> {
    const { progress } = this.options;
    progress('Checking the server');
    const active = (await this.checkServer(target, site)).get('active');
    const previous = (
      await this.remote(target, PREVIOUS, [site], { failure: 'The publishing history is missing.' })
    ).stdout.trim();
    if (!active || !tagPattern.test(active) || !tagPattern.test(previous)) {
      throw new PublishError('There is no earlier version on this server to go back to.');
    }
    progress('Starting the previous version');
    const version = previous.split('-')[0]!;
    try {
      await this.remote(target, START, [site, previous], {
        timeoutMs: 300_000,
        failure: 'The previous version did not start.'
      });
      progress('Checking the website from here');
      await this.checkSite(address, version, undefined, target);
    } catch (error) {
      await this.tryRemote(target, START, [site, active], 300_000);
      throw new PublishError(
        `${error instanceof PublishError ? error.message : 'The website check failed.'} The current version was started again.`
      );
    }
    await this.remote(target, FORGET, [site, active], {
      failure: 'The previous version is online, but the server could not save its history.'
    });
    return { version };
  }

  private async checkAddress(address: string, target: ServerTarget): Promise<void> {
    try {
      if ((await this.resolveHost(address)).length) return;
    } catch {
      // Reported below: the name has no address yet.
    }
    throw new PublishError(
      `${address} does not point anywhere yet. Where you manage the domain, add an A record for ${address} that points to ${target.host}. Then publish again. A new record can take a few minutes to work.`
    );
  }

  private async checkServer(target: ServerTarget, site: string): Promise<Map<string, string>> {
    if (target.keyPath) {
      const info = await stat(target.keyPath).catch(() => undefined);
      if (!info?.isFile()) throw new PublishError('The key file was not found. Choose it again.');
    }
    const { stdout } = await this.remote(target, INSPECT, [site], {
      failure: 'The server could not be checked. It must run Linux.'
    });
    const found = new Map(
      stdout
        .split('\n')
        .map((line) => /^([a-z]+)=(\S+)$/.exec(line.trim()))
        .filter((match) => match !== null)
        .map((match) => [match[1]!, match[2]!])
    );
    const docker = found.get('docker');
    if (docker === 'missing' || found.get('compose') === 'missing') {
      throw new PublishError(
        'Docker is not installed on this server, or Docker Compose is missing. Install both with the steps for your server at https://docs.docker.com/engine/install/, then publish again.'
      );
    }
    if (docker === 'refused') {
      throw new PublishError(
        `The account ${target.user} is not allowed to use Docker on this server, or Docker is not running. On the server, run: sudo usermod -aG docker ${target.user}. Then publish again.`
      );
    }
    if (!docker || !(parseInt(docker, 10) >= 28)) {
      throw new PublishError(
        `This server has Docker ${displayText(docker ?? 'of an unknown version')}. The website needs Docker 28 or later. Update Docker, then publish again.`
      );
    }
    if (Number(found.get('disk')) < 3_000_000) {
      throw new PublishError(
        'This server has less than 3 GB of free disk space. Free some space, then publish again.'
      );
    }
    if (found.get('ports') === 'busy') {
      throw new PublishError(
        'Another web server already uses port 80 or 443 on this server. Use a server without one, or download the ZIP and follow DEPLOY.md to run the website behind it.'
      );
    }
    return found;
  }

  private async checkFileMaker(target: ServerTarget, site: string, tag: string): Promise<void> {
    const { stdout } = await this.remote(target, CHECK, [site, tag], {
      timeoutMs: 120_000,
      failure: 'The FileMaker check could not run on the server.'
    });
    const answer = /filemaker=([a-z0-9-]+)/.exec(stdout)?.[1];
    if (answer === 'ok') return;
    if (answer === 'code-212' || answer === 'http-401') {
      throw new PublishError(
        'FileMaker did not accept the account name or password for the website. Check them and publish again.'
      );
    }
    if (answer === 'certificate') {
      throw new PublishError(
        'The web server does not trust your FileMaker Server’s certificate. Install a certificate from a public authority on FileMaker Server, then publish again.'
      );
    }
    if (answer === 'code-802') {
      throw new PublishError(
        'FileMaker Server could not open that file. Check that it is hosted and open, then publish again.'
      );
    }
    if (answer?.startsWith('code-') || answer?.startsWith('http-')) {
      throw new PublishError(
        `FileMaker Server answered with ${answer.replace('code-', 'error ').replace('http-', 'web status ')}. Check that the Data API is on and that the website’s account has the fmrest extended privilege.`
      );
    }
    throw new PublishError(
      'The web server cannot reach your FileMaker Server. FileMaker Server must accept HTTPS connections from the web server. A FileMaker Server that is only on your office network cannot be reached from a cloud server without a firewall rule or a private connection.'
    );
  }

  /** Reads the public address the way a visitor does. A new certificate can take a minute. */
  private async checkSite(
    address: string,
    version: string,
    formId: string | undefined,
    target: ServerTarget
  ): Promise<void> {
    const attempts = this.options.attempts ?? 24;
    let last: SiteProbe = {};
    for (let attempt = 0; attempt < attempts; attempt++) {
      this.options.signal?.throwIfAborted();
      if (attempt) await new Promise((done) => setTimeout(done, this.options.waitMs ?? 5000));
      last = await this.probe(`https://${address}/api/health`);
      if (last.status !== 200) continue;
      let health: { ok?: unknown; version?: unknown } = {};
      try {
        health = JSON.parse(last.body ?? '') as typeof health;
      } catch {
        // Some other site answered; the wrong version is reported below.
      }
      if (health.ok !== true || health.version !== version) continue;
      if (!formId) return;
      last = await this.probe(`https://${address}/intake/${formId}`);
      if (last.status === 200) return;
    }
    const { error, status } = last;
    if (error && /CERT|SELF_SIGNED|UNABLE_TO|ALTNAME|EPROTO|SSL/.test(error)) {
      throw new PublishError(
        `The website started, but ${address} has no valid HTTPS certificate yet. Check that ${address} points to ${target.host} and that ports 80 and 443 are open to everyone.`
      );
    }
    if (error) {
      throw new PublishError(
        `The website started, but https://${address} does not answer from here. Open ports 80 and 443 in your cloud provider’s firewall (Amazon calls it a security group), and check that ${address} points to ${target.host}.`
      );
    }
    if (status === 200) {
      throw new PublishError(
        `https://${address} answers, but with a different website or version. Check that ${address} points to ${target.host}.`
      );
    }
    throw new PublishError(
      `The website started, but https://${address} answered with web status ${status ?? 'unknown'}.`
    );
  }

  private async tryRemote(
    target: ServerTarget,
    script: string,
    words: string[],
    timeoutMs = 60_000
  ): Promise<CommandResult | undefined> {
    try {
      // Cleaning up goes on after a cancel, so it does not take the signal.
      return await this.run('ssh', this.sshArgs(target, remoteCommand(script, ...words)), {
        timeoutMs
      });
    } catch {
      return undefined;
    }
  }

  private async remote(
    target: ServerTarget,
    script: string,
    words: string[],
    options: { input?: Buffer; timeoutMs?: number; failure: string }
  ): Promise<CommandResult> {
    const args = this.sshArgs(target, remoteCommand(script, ...words));
    const attempt = async () => {
      try {
        return await this.run('ssh', args, {
          input: options.input,
          timeoutMs: options.timeoutMs ?? 60_000,
          signal: this.options.signal
        });
      } catch (error) {
        const { code, name } = error as NodeJS.ErrnoException;
        if (code === 'ENOENT') {
          throw new PublishError(
            'This computer has no ssh command. On Windows, add the OpenSSH Client under Settings, System, Optional features. Then restart VS Code.'
          );
        }
        if (name === 'AbortError') throw new PublishError('Publishing was cancelled.');
        throw error;
      }
    };
    let result = await attempt();
    if (result.code === 255 && /host key verification failed/i.test(result.stderr)) {
      if (/IDENTIFICATION HAS CHANGED/.test(result.stderr)) {
        throw new PublishError(
          `${target.host} is not the server you used before: its identity key changed. If you rebuilt the server, run: ssh-keygen -R ${target.port === 22 ? target.host : `[${target.host}]:${target.port}`} -f "${this.options.knownHostsFile}". If you did not, stop and ask whoever runs it.`
        );
      }
      await this.acceptHost(target);
      result = await attempt();
    }
    if (result.code === 0) return result;
    if (result.code === 255) throw new PublishError(connectionProblem(result.stderr, target));
    throw new PublishError(
      options.failure,
      (result.stdout + result.stderr).split('\n').slice(-25).join('\n').trim()
    );
  }

  private sshArgs(target: ServerTarget, command: string): string[] {
    const quoted = (file: string) => `"${file.replace(/\\/g, '/')}"`;
    return [
      '-T',
      ...[
        'BatchMode=yes',
        'StrictHostKeyChecking=yes',
        `UserKnownHostsFile=${quoted(this.options.knownHostsFile)} ${quoted(path.join(homedir(), '.ssh', 'known_hosts'))}`,
        'ConnectTimeout=15',
        'ServerAliveInterval=15',
        'ServerAliveCountMax=8',
        'ForwardAgent=no',
        'ForwardX11=no',
        'ClearAllForwardings=yes',
        'PermitLocalCommand=no',
        'RemoteCommand=none',
        ...(target.keyPath ? ['IdentitiesOnly=yes'] : [])
      ].flatMap((option) => ['-o', option]),
      ...(target.keyPath ? ['-i', target.keyPath] : []),
      '-p',
      String(target.port),
      '-l',
      target.user,
      '--',
      target.host,
      command
    ];
  }

  /** Shows a new server's identity and remembers exactly the keys the user agreed to. */
  private async acceptHost(target: ServerTarget): Promise<void> {
    const timeoutMs = 30_000;
    const scan = await this.run(
      'ssh-keyscan',
      ['-T', '10', '-p', String(target.port), '--', target.host],
      { timeoutMs }
    );
    const keys = scan.stdout
      .split('\n')
      .filter((line) => /^\S+ (?:ssh|ecdsa|sk)-[a-z0-9@.-]+ [A-Za-z0-9+/=]+$/.test(line.trim()))
      .join('\n');
    if (!keys) throw new PublishError(connectionProblem('timed out', target));
    const prints = await this.run('ssh-keygen', ['-l', '-f', '-'], {
      input: Buffer.from(keys + '\n'),
      timeoutMs
    });
    const fingerprints = [
      ...prints.stdout.matchAll(/(SHA256:[A-Za-z0-9+/]+).*\(([A-Z0-9-]+)\)/g)
    ].map((match) => `${match[2]} ${match[1]}`);
    if (!fingerprints.length) throw new PublishError('The server’s identity could not be read.');
    if (!(await this.options.confirmHost(target.host, fingerprints))) {
      throw new PublishError('Publishing was cancelled. Nothing was sent to the server.');
    }
    await mkdir(path.dirname(this.options.knownHostsFile), { recursive: true });
    await appendFile(this.options.knownHostsFile, keys + '\n', { mode: 0o600 });
  }
}

function connectionProblem(stderr: string, target: ServerTarget): string {
  if (/permission denied/i.test(stderr)) {
    return `The server did not accept your key for the account ${target.user}. Choose the key file you got when you created the server. If your key has a passphrase, add it first with: ssh-add. Signing in with a password is not supported.`;
  }
  if (/unprotected private key|bad permissions/i.test(stderr)) {
    return 'Your key file can be read by other people on this computer, so ssh refuses to use it. Change its permissions so that only you can read it: chmod 600, followed by the key file.';
  }
  if (/could not resolve/i.test(stderr)) {
    return `The server address ${target.host} was not found. Check the spelling.`;
  }
  if (/timed out|refused|no route|unreachable/i.test(stderr)) {
    return `The server ${target.host} does not answer on port ${target.port}. Check the address, that the server is running, and that its firewall allows SSH from this computer.`;
  }
  return `The connection to ${target.host} ended early. Try again.`;
}
