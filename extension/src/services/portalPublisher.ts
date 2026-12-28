import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { appendFile, mkdir, stat } from 'node:fs/promises';
import * as https from 'node:https';
import { homedir } from 'node:os';
import path from 'node:path';

import { displayText } from '../ai/aiText';
import { RELEASE_HEADER, tarFiles, webAddress, type HostedPackage } from './portalPackage';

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
  headers?: Record<string, string | string[] | undefined>;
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

export const NEEDS_HTTPS =
  'The website signs in to FileMaker Server over the internet, so the connection must use https://. Turn on HTTPS on FileMaker Server, change the address in your connection and publish again.';

const OUTPUT_LIMIT = 256 * 1024;
const KEEP_RELEASES = 5;
/** Room for an interrupted start to end first, and for the new one to report healthy. */
const START_TIMEOUT = 420_000;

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
export const probeSite = (url: string, cancelled?: AbortSignal): Promise<SiteProbe> =>
  new Promise((resolve) => {
    // The timeout alone would let a slow drip of bytes go on for ever.
    const signal = AbortSignal.any([
      AbortSignal.timeout(20_000),
      ...(cancelled ? [cancelled] : [])
    ]);
    const request = https.get(url, { timeout: 10_000, agent: false, signal }, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => {
        if (body.length < 4096) body += chunk.toString();
      });
      response.on('end', () =>
        resolve({ status: response.statusCode, body, headers: response.headers })
      );
      response.on('error', () => resolve({ error: 'READ' }));
    });
    request.on('timeout', () => request.destroy(Object.assign(new Error(), { code: 'ETIMEDOUT' })));
    request.on('error', (error: NodeJS.ErrnoException) =>
      resolve({ error: error.code ?? 'UNKNOWN' })
    );
  });

/**
 * A page that shows records only has no form: its address leads to its own record list, or to the
 * staff area. Any other redirect is not the portal answering.
 */
function leadsToRecords(probe: SiteProbe, address: string, formId: string): boolean {
  const location = probe.headers?.location;
  if (probe.status !== 307 || typeof location !== 'string') return false;
  const origin = `https://${address}`;
  if (!URL.canParse(location, origin)) return false;
  const url = new URL(location, origin);
  return (
    url.origin === new URL(origin).origin &&
    [`/portal/${formId}`, `/staff/${formId}`].includes(url.pathname)
  );
}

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

/**
 * One change to the website at a time, for every account on the server, even when an earlier ssh
 * ended before its command did. The file is never written, so another account can open it too.
 */
const ONE_AT_A_TIME = `if command -v flock >/dev/null 2>&1; then
  l="/tmp/fmweb-$1.lock"
  (umask 022; set -C; : >"$l") 2>/dev/null || true
  exec 9<"$l"
  flock 9
fi`;

/** The web address a release was made for, from its own web server settings. */
const addressOf = (release: string) =>
  `sed -n "s/^\\([a-z0-9.-]*\\) {$/\\1/p" "$d/releases/${release}/Caddyfile" 2>/dev/null | head -n 1`;

/** Changes as soon as anyone else starts to publish, undo or take the website over. */
const STATE = 'cat "$d/owner" "$d/history" "$d/turn" 2>/dev/null | cksum | cut -d " " -f 1';

/**
 * Which folder the running website comes from. Docker runs one for all accounts together. The
 * short-lived container that checks FileMaker for another account is not a website.
 */
const RUNNING = `p="$(cd "$d" 2>/dev/null && pwd -P)" || p="$d"
docker ps --filter "label=com.docker.compose.project=fmweb-$1" --filter "label=com.docker.compose.service=portal" --filter "label=com.docker.compose.oneoff=False" --format "{{.Label \\"com.docker.compose.project.working_dir\\"}}" | while IFS= read -r w; do
  case "$w" in
    ("$d/releases/"* | "$p/releases/"*) echo "running=\${w##*/}" ;;
    (*) echo elsewhere=yes ;;
  esac
done`;

const INSPECT = `${HOME_DIR}
case "$(cloud-init status 2>/dev/null)" in *running*) echo docker=installing; exit 0;; esac
command -v docker >/dev/null 2>&1 || { echo docker=missing; exit 0; }
docker info >/dev/null 2>&1 || { echo docker=refused; exit 0; }
echo "docker=$(docker version --format "{{.Server.Version}}")"
docker compose version >/dev/null 2>&1 || { echo compose=missing; exit 0; }
echo compose=ok
echo "disk=$(df -Pk "$HOME" | tail -n 1 | tr -s " " | cut -d " " -f 4)"
echo "state=$(${STATE})"
[ -s "$d/owner" ] && echo "owner=$(head -n 1 "$d/owner")"
if [ -s "$d/history" ]; then
  a="$(head -n 1 "$d/history")"
  echo "active=$a"
  [ -f "$d/releases/$a/portal.env" ] && echo settings=yes
  echo "address=$(${addressOf('$a')})"
fi
${RUNNING}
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
rm -rf "$r.part" "$r.tar"
cat >"$r.tar"
[ "$(wc -c <"$r.tar")" -eq "$3" ]
mkdir "$r.part"
tar -xf "$r.tar" -C "$r.part"
rm -f "$r.tar"
mv "$r.part" "$r"`;

const BUILD = `set -eu
${HOME_DIR}
cd "$d/releases/$2"
docker compose pull --quiet --policy missing web 2>&1
docker compose build portal 2>&1`;

const CHECK = `set -eu
${HOME_DIR}
cd "$d/releases/$2"
docker compose run --rm --no-deps -T -v "$PWD/check-filemaker.mjs:/tmp/check-filemaker.mjs:ro" portal node /tmp/check-filemaker.mjs 2>/dev/null </dev/null`;

const CHANGED = 'publish-state-changed';

/**
 * The first start of a publish or undo takes the turn, if nobody else changed the website since it
 * was looked at. Everything after it, also putting the old version back, needs that same turn.
 * The sign-in must still be the one this publish or undo put there, not one from another window.
 */
const HAS_TURN = '[ "$(cat "$d/turn" 2>/dev/null)" = "$4" ]';

const NOT_MINE = `{ echo ${CHANGED}; exit 1; }`;

/**
 * Each version holds its own sign-in, so a publish that stops halfway, for any reason, cannot
 * change the one the live website uses. A version that runs keeps the one it started with, also
 * when the history does not name it yet. The file beside the version says which publish or undo the
 * sign-in came from, and nobody can write once somebody else changed the website.
 */
const WRITE_SETTINGS = `${HOME_DIR}
umask 077
${ONE_AT_A_TIME}
[ "$(${STATE})" = "$5" ] || ${NOT_MINE}
if { ${RUNNING}
} | grep -qx "running=$2"; then ${NOT_MINE}; fi
cd "$d/releases/$2"
trap "rm -f portal.env.new" EXIT`;
const SETTINGS_WRITTEN = `chmod 600 portal.env.new
rm -f "$d/releases/$2.turn"
mv portal.env.new portal.env
echo "$4" >"$d/releases/$2.turn"`;

const SETTINGS = `set -eu
${WRITE_SETTINGS}
cat >portal.env.new
[ "$(wc -c <portal.env.new)" -eq "$3" ]
${SETTINGS_WRITTEN}`;

/** Gives one version the sign-in of another: the live one's, for a new version or an undo. */
const KEEP_SETTINGS = `set -eu
${WRITE_SETTINGS}
cp "$d/releases/$3/portal.env" portal.env.new
${SETTINGS_WRITTEN}`;

const HERE = `[ -z "$({ ${RUNNING}
} | grep elsewhere)" ] || ${NOT_MINE}`;

const START = `set -eu
${HOME_DIR}
${ONE_AT_A_TIME}
${HAS_TURN} || [ "$(${STATE})" = "$5" ] || ${NOT_MINE}
${HERE}
cd "$d/releases/$2"
[ -z "\${6:-}" ] || [ "$(cat "$d/releases/$2.turn" 2>/dev/null)" = "$6" ] || ${NOT_MINE}
echo "$4" >"$d/turn"
[ -s "$d/history" ] || echo "$3" >"$d/owner"
docker compose up -d --no-build --remove-orphans --wait --wait-timeout 150 2>&1`;

/**
 * Only for a first version that failed: never someone else's website. If its start never reached
 * the server there is nothing to stop, and one that still arrives later is turned away.
 */
const STOP = `${HOME_DIR}
${ONE_AT_A_TIME}
if ! ${HAS_TURN} && [ "$(${STATE})" = "$5" ]; then echo "over-$4" >"$d/turn"; exit; fi
${HAS_TURN} || ${NOT_MINE}
${HERE}
[ ! -s "$d/history" ] && [ "$(cat "$d/owner")" = "$3" ] || exit 1
cd "$d/releases/$2" && docker compose down 2>&1 && rm -f "$d/owner"`;

const UNCHANGED = `${HOME_DIR}
[ "$(${STATE})" = "$2" ] || echo ${CHANGED}`;

const LOGS = `${HOME_DIR}
cd "$d/releases/$2" && docker compose logs --no-color --no-log-prefix --tail 15 portal 2>&1`;

/**
 * The newest entry is live. Older ones stay for undo; anything past the limit is removed. A site
 * taken over from another project starts a new history, so undo never brings that project back.
 */
const RECORD = `set -eu
${HOME_DIR}
${ONE_AT_A_TIME}
${HAS_TURN} || ${NOT_MINE}
cd "$d"
touch history owner
[ "$(cat owner)" = "$3" ] || : >history
echo "$3" >owner
{ echo "$2"; grep -vx "$2" history || true; } | head -n ${KEEP_RELEASES} >history.new
mv history.new history
rm -f releases/*/portal.env.new
for r in releases/*; do
  t="\${r#releases/}"
  [ "$t" = "$2" ] || rm -f "releases/$t/portal.env" || true
  grep -qx "$t" history && continue
  rm -rf "releases/$t" 2>/dev/null || true
  docker image rm "fmweb-$1:$t" >/dev/null 2>&1 || true
done`;

/** A version that is not online does not keep the passwords this publish or undo gave it. */
const DROP_SETTINGS = `${HOME_DIR}
${ONE_AT_A_TIME}
[ "$(cat "$d/releases/$2.turn" 2>/dev/null)" = "$3" ] || exit
[ "$(head -n 1 "$d/history" 2>/dev/null)" = "$2" ] && exit
{ ${RUNNING}
} | grep -qx "running=$2" && exit
rm -f "$d/releases/$2/portal.env" "$d/releases/$2.turn"`;

const FORGET = `set -eu
${HOME_DIR}
${ONE_AT_A_TIME}
${HAS_TURN} || ${NOT_MINE}
cd "$d"
grep -vx "$2" history >history.new || true
mv history.new history
rm -f "releases/$2/portal.env"`;

const PREVIOUS = `${HOME_DIR}
p="$(sed -n 2p "$d/history" 2>/dev/null)"
[ -n "$p" ] || exit 0
echo "tag=$p"
echo "address=$(${addressOf('$p')})"
echo "form=$(sed -n "s|^- .https://[^/]*/intake/\\([A-Za-z0-9_-]*\\).*|\\1|p" "$d/releases/$p/START-HERE.md" 2>/dev/null | head -n 1)"
echo "id=$(sed -n "s/.*header [/]api[/]health ${RELEASE_HEADER} \\([a-f0-9]*\\).*/\\1/p" "$d/releases/$p/Caddyfile" 2>/dev/null | head -n 1)"
exit 0`;

/** The new version is, or may be, the one online, so its staff password is the one that counts. */
export class OnlineError extends PublishError {}

export interface PublishRequest {
  target: ServerTarget;
  site: string;
  /** Names the project on this computer, so one project never replaces another unasked. */
  owner: string;
  address: string;
  formId: string;
  release: HostedPackage & { version: string };
  /** The private settings to send. Leave out to keep the ones the live version uses. */
  settings?: Buffer;
  /** The version this computer last put online. Needed to keep its sign-in. */
  live?: string;
  /** Values that must never appear in a message. */
  secrets?: string[];
}

export interface PublisherOptions {
  /** Where servers the user accepted are remembered. */
  knownHostsFile: string;
  run?: RunCommand;
  probe?: (url: string, signal?: AbortSignal) => Promise<SiteProbe>;
  resolve?: (host: string) => Promise<string[]>;
  confirmHost: (host: string, fingerprints: string[]) => Promise<boolean>;
  /** Asked when the server already runs a website from another project or computer. */
  confirmReplace: (host: string, address: string) => Promise<boolean>;
  progress: (step: string) => void;
  signal?: AbortSignal;
  waitMs?: number;
  attempts?: number;
}

/** Docker and npm name a download that did not answer in these ways. */
const DOWNLOAD_FAILED =
  /Client\.Timeout|context deadline exceeded|i\/o timeout|no such host|TLS handshake timeout|EAI_AGAIN|ENOTFOUND|ETIMEDOUT/;

/** The website runs a version the history does not name: a publish or undo ended halfway. */
const switchedOver = (server: Map<string, string>) =>
  server.has('running') && server.get('running') !== server.get('active');

const stateOf = (server: Map<string, string>) =>
  /^\d+$/.exec(server.get('state') ?? '')?.[0] ?? '0';

const CHANGED_MEANWHILE =
  'Someone else published to this server at the same time. Their website was left alone. Check it, then publish again.';

const tagPattern = /^[1-9]\d{0,15}-[a-f0-9]{12}$/;

/** Publishes a prepared release to one Linux server over the computer's own ssh. */
export class PortalPublisher {
  private readonly run: RunCommand;
  private readonly probe: (url: string, signal?: AbortSignal) => Promise<SiteProbe>;
  private readonly resolveHost: (host: string) => Promise<string[]>;
  /** The owner the user agreed to replace. Another one asks again. */
  private replaceAccepted?: string;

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
    owner: string,
    address: string,
    /** The new version brings its own sign-in, or keeps the one of this live version. */
    signIn: { sent: true } | { sent: false; live?: string }
  ): Promise<{ active?: string; running?: string; state: string }> {
    this.options.progress('Checking the web address');
    await this.checkAddress(address, target);
    this.options.progress('Checking the server');
    const server = await this.checkServer(target, site);
    const active = server.get('active');
    if (
      (active || server.has('owner')) &&
      server.get('owner') !== owner &&
      this.replaceAccepted !== (server.get('owner') ?? '')
    ) {
      const other = /^[a-z0-9.-]+$/.exec(server.get('address') ?? '')?.[0] ?? 'an unknown address';
      if (!signIn.sent) {
        throw new PublishError(
          `This server now runs a website from another project or computer, at ${other}. To replace it, select “Change the sign-in the website uses”, check the account and publish again.`
        );
      }
      if (!(await this.options.confirmReplace(target.host, other))) {
        throw new PublishError('Publishing was cancelled. The website on the server is unchanged.');
      }
      this.replaceAccepted = server.get('owner') ?? '';
    }
    if (!signIn.sent && !server.has('settings')) {
      throw new PublishError(
        'This server does not have the website’s FileMaker sign-in yet. Select “Change the sign-in the website uses”, enter it and publish again.'
      );
    }
    if (!signIn.sent && (active?.split('-')[0] !== signIn.live || switchedOver(server))) {
      throw new PublishError(
        'The last publish did not finish, so it is not certain which FileMaker sign-in the website uses now. Select “Change the sign-in the website uses”, check the account and publish again.'
      );
    }
    return { active, running: server.get('running'), state: stateOf(server) };
  }

  public async publish(request: PublishRequest): Promise<{ url: string }> {
    const { target, site, owner, address, release } = request;
    const { progress } = this.options;
    const redact = (text: string) =>
      (request.secrets ?? [])
        .filter(Boolean)
        .reduce((result, secret) => result.split(secret).join('[hidden]'), text);

    const {
      active: previous,
      running,
      state
    } = await this.inspect(
      target,
      site,
      owner,
      address,
      request.settings ? { sent: true } : { sent: false, live: request.live }
    );
    // It can be online without being in the history yet, and must keep the sign-in it runs with.
    if ([previous, running].includes(release.tag)) {
      throw new PublishError(
        `Version ${release.version} is already online. Select Publish to prepare a new version and replace it.`
      );
    }

    const turn = randomBytes(12).toString('hex');
    progress('Sending the website');
    const upload = tarFiles(release.files);
    await this.remote(target, UPLOAD, [site, release.tag, String(upload.length)], {
      input: upload,
      timeoutMs: 300_000,
      failure: 'The website files could not be sent to the server.'
    });
    try {
      if (request.settings) {
        const size = String(request.settings.length);
        await this.remote(target, SETTINGS, [site, release.tag, size, turn, state], {
          input: request.settings,
          timeoutMs: START_TIMEOUT,
          failure: 'The FileMaker sign-in could not be saved on the server.'
        });
      } else {
        await this.remote(target, KEEP_SETTINGS, [site, release.tag, previous!, turn, state], {
          timeoutMs: START_TIMEOUT,
          failure: 'The FileMaker sign-in could not be read on the server.'
        });
      }
      progress('Building the website (the first time takes a few minutes)');
      await this.remote(target, BUILD, [site, release.tag], {
        timeoutMs: 1_800_000,
        failure:
          'The website could not be built on the server. Check that it has at least 2 GB of memory and 3 GB of free disk space.'
      });
      progress('Checking that the server can reach FileMaker');
      await this.checkFileMaker(target, site, release.tag);
    } catch (error) {
      // Nothing was switched over yet, so the running website is untouched.
      await this.tryRemote(target, DROP_SETTINGS, [site, release.tag, turn], START_TIMEOUT);
      if (!(error instanceof PublishError)) throw error;
      // Another publish that went online meanwhile also removed the files prepared here.
      const now = error.log && (await this.tryRemote(target, UNCHANGED, [site, state]));
      if (error.log?.includes(CHANGED) || (now && now.stdout.includes(CHANGED)))
        throw new PublishError(CHANGED_MEANWHILE);
      throw new PublishError(
        DOWNLOAD_FAILED.test(error.log ?? '')
          ? 'The server could not download Docker images or Node.js packages. Check that it can reach the internet, then try again.'
          : error.message,
        error.log && redact(error.log)
      );
    }

    progress('Starting the website');
    let failure: PublishError | undefined;
    try {
      await this.remote(target, START, [site, release.tag, owner, turn, state, turn], {
        timeoutMs: START_TIMEOUT,
        failure: 'The website did not start.'
      });
      progress('Checking the website from here');
      await this.checkSite(address, release.version, target, request.formId, release.id);
    } catch (error) {
      failure =
        error instanceof PublishError
          ? error
          : new PublishError(
              this.options.signal?.aborted
                ? 'Publishing was cancelled.'
                : 'The website check failed.'
            );
    }
    if (!failure) {
      // The new version works, so a problem from here on never takes it down again.
      for (let attempt = 0; attempt < 3; attempt++) {
        const saved = await this.tryRemote(
          target,
          RECORD,
          [site, release.tag, owner, turn],
          START_TIMEOUT
        );
        if (saved?.code === 0) return { url: `https://${address}/intake/${request.formId}` };
        if (saved?.stdout.includes(CHANGED)) throw new PublishError(CHANGED_MEANWHILE);
      }
      throw new OnlineError(
        `Version ${release.version} is online at https://${address}, but the server could not save its publishing history. Publish again to save it.`
      );
    }

    if (failure.log?.includes(CHANGED)) {
      await this.tryRemote(target, DROP_SETTINGS, [site, release.tag, turn], START_TIMEOUT);
      throw new PublishError(CHANGED_MEANWHILE);
    }

    // Log lines are shown only when every private value they could hold is known here.
    const log = request.settings
      ? redact(
          [failure.log, (await this.tryRemote(target, LOGS, [site, release.tag]))?.stdout]
            .filter(Boolean)
            .join('\n')
        )
      : undefined;
    if (previous && tagPattern.test(previous)) {
      progress('Returning to the previous version');
      const restored = await this.tryRemote(
        target,
        START,
        [site, previous, owner, turn, state],
        START_TIMEOUT
      );
      if (restored?.stdout.includes(CHANGED)) throw new PublishError(CHANGED_MEANWHILE);
      const back = restored?.code === 0;
      if (back)
        await this.tryRemote(target, DROP_SETTINGS, [site, release.tag, turn], START_TIMEOUT);
      throw new (back ? PublishError : OnlineError)(
        `${failure.message} ${
          back
            ? 'The previous version is running again.'
            : 'The previous version could not be restarted. Sign in to the server to check it.'
        }`,
        log
      );
    }
    const stop = await this.tryRemote(
      target,
      STOP,
      [site, release.tag, owner, turn, state],
      START_TIMEOUT
    );
    if (stop?.stdout.includes(CHANGED)) throw new PublishError(CHANGED_MEANWHILE);
    const stopped = stop?.code === 0;
    if (stopped)
      await this.tryRemote(target, DROP_SETTINGS, [site, release.tag, turn], START_TIMEOUT);
    throw new (stopped ? PublishError : OnlineError)(
      `${failure.message} ${
        stopped
          ? 'The new website was stopped.'
          : 'The new website could not be stopped, so it may be online. Publish again, or sign in to the server to check it.'
      }`,
      log
    );
  }

  /** Returns to the version before the live one. */
  public async undo(
    target: ServerTarget,
    site: string,
    owner: string,
    /** The version this computer last put online. */
    live: string
  ): Promise<{ version: string; address: string; formId?: string }> {
    const { progress } = this.options;
    progress('Checking the server');
    const server = await this.checkServer(target, site);
    if (server.has('active') && server.get('owner') !== owner) {
      throw new PublishError(
        'This server now runs a website from another project or computer. Undo it from there.'
      );
    }
    const active = server.get('active');
    if (active && (active.split('-')[0] !== live || switchedOver(server))) {
      throw new PublishError(
        'The last publish or undo did not finish, so it is not certain which version is online. Publish again first.'
      );
    }
    const { stdout } = await this.remote(target, PREVIOUS, [site], {
      failure: 'The publishing history is missing.'
    });
    const previous = /^tag=(\S+)$/m.exec(stdout)?.[1] ?? '';
    if (!active || !tagPattern.test(active) || !tagPattern.test(previous)) {
      throw new PublishError('There is no earlier version on this server to go back to.');
    }
    // An earlier version may have been published at another web address.
    const address = webAddress(/^address=(\S+)$/m.exec(stdout)?.[1] ?? '');
    // It may not have today's forms, so the server says which one to open.
    const formId = /^form=(\S+)$/m.exec(stdout)?.[1];
    // Another portal at that address can have the same version number and form.
    const id = /^id=([a-f0-9]+)$/m.exec(stdout)?.[1];
    progress('Starting the previous version');
    const version = previous.split('-')[0]!;
    const turn = randomBytes(12).toString('hex');
    const state = stateOf(server);
    try {
      await this.remote(target, KEEP_SETTINGS, [site, previous, active, turn, state], {
        timeoutMs: START_TIMEOUT,
        failure: 'The FileMaker sign-in could not be read on the server.'
      });
      await this.remote(target, START, [site, previous, owner, turn, state, turn], {
        timeoutMs: START_TIMEOUT,
        failure: 'The previous version did not start.'
      });
      progress('Checking the website from here');
      await this.checkSite(address, version, target, formId, id);
    } catch (error) {
      if (error instanceof PublishError && error.log?.includes(CHANGED)) {
        throw new PublishError(CHANGED_MEANWHILE);
      }
      const restored = await this.tryRemote(
        target,
        START,
        [site, active, owner, turn, state],
        START_TIMEOUT
      );
      if (restored?.stdout.includes(CHANGED)) throw new PublishError(CHANGED_MEANWHILE);
      if (restored?.code === 0)
        await this.tryRemote(target, DROP_SETTINGS, [site, previous, turn], START_TIMEOUT);
      throw new PublishError(
        `${error instanceof PublishError ? error.message : 'The website check failed.'} ${
          restored?.code === 0
            ? 'The current version was started again.'
            : 'The current version could not be started again, so the earlier one may be online. Publish again, or sign in to the server to check it.'
        }`
      );
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const saved = await this.tryRemote(
        target,
        FORGET,
        [site, active, owner, turn],
        START_TIMEOUT
      );
      if (saved?.code === 0) return { version, address, formId };
      if (saved?.stdout.includes(CHANGED)) throw new PublishError(CHANGED_MEANWHILE);
    }
    throw new PublishError(
      `Version ${version} is online again, but the server could not save its publishing history. Publish again to save it.`
    );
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
    if (docker === 'installing') {
      throw new PublishError(
        'The server is still setting itself up after its first start. Try again in two minutes.'
      );
    }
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
    // Docker runs one website for the whole server, but each sign-in name keeps its own versions.
    // From here the other one could not be started again if something failed, so it is left alone.
    if (found.has('elsewhere')) {
      throw new PublishError(
        `This server already runs a website that ${target.user} did not publish from here. It was started with another sign-in name or by hand from another folder. Use the sign-in name it was published with, use another server, or stop that website on the server first.`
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
    if (answer === 'insecure') throw new PublishError(NEEDS_HTTPS);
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
    target: ServerTarget,
    formId?: string,
    /** What the new version calls itself, so another portal at this address is not mistaken for it. */
    release?: string
  ): Promise<void> {
    const attempts = this.options.attempts ?? 24;
    let last: SiteProbe = {};
    for (let attempt = 0; attempt < attempts; attempt++) {
      this.options.signal?.throwIfAborted();
      if (attempt) await new Promise((done) => setTimeout(done, this.options.waitMs ?? 5000));
      last = await this.probe(`https://${address}/api/health`, this.options.signal);
      if (last.status !== 200) continue;
      let health: { ok?: unknown; version?: unknown } = {};
      try {
        health = JSON.parse(last.body ?? '') as typeof health;
      } catch {
        // Some other site answered; the wrong version is reported below.
      }
      if (health.ok !== true || health.version !== version) continue;
      if (release && last.headers?.[RELEASE_HEADER] !== release) continue;
      if (!formId) return;
      last = await this.probe(`https://${address}/intake/${formId}`, this.options.signal);
      if (last.status === 200 || leadsToRecords(last, address, formId)) return;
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
        const known = target.port === 22 ? target.host : `[${target.host}]:${target.port}`;
        throw new PublishError(
          `${target.host} is not the server you used before: its identity key changed. If you rebuilt the server, run these two commands: ssh-keygen -R "${known}" -f "${this.options.knownHostsFile}" and ssh-keygen -R "${known}". If you did not, stop and ask whoever runs it.`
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
