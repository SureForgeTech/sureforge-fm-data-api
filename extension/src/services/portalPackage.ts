import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';

import { displayText } from '../ai/aiText';

/** Files by their path inside the package, always with forward slashes. */
export type PackageFiles = ReadonlyMap<string, Buffer>;

/** Official Caddy image (2.11.9-alpine), pinned by digest. It gets and renews the certificate. */
export const CADDY_IMAGE =
  'caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0';

/** Each version names itself in this header, next to its health answer. */
export const RELEASE_HEADER = 'x-portal-release';

/** The address a ZIP carries when the user has not chosen one yet. */
export const PLACEHOLDER_ADDRESS = 'portal.example.com';

/** The website's own name, for example `portal.example.com`. No scheme, port or path. */
export function webAddress(value: unknown): string {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const host = text.replace(/^https:\/\//, '').replace(/\/$/, '');
  if (
    host.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(host)
  ) {
    throw new Error(
      'Enter the web address on its own, for example portal.example.com. An IP address cannot be used.'
    );
  }
  return host;
}

/** The FileMaker sign-in and staff sign-in the website runs with. */
export interface PortalSecrets {
  dataApiUrl: string;
  database: string;
  username: string;
  password: string;
  staffPassword: string;
}

/** One value for a Compose env file: single quotes keep `$`, `#`, quotes and spaces as they are. */
function envValue(name: string, value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value) || value.includes('\\')) {
    throw new Error(
      `${name} contains a backslash, a line break or another control character, which a server settings file cannot hold. Use a different one for the website's account.`
    );
  }
  return `'${value.split("'").join("\\'")}'`;
}

/** The website's private settings file. It is sent on its own and is never part of a release. */
export function portalEnv(secrets: PortalSecrets): Buffer {
  const lines = [
    ['FMWEB_DATA_API_URL', secrets.dataApiUrl, 'The FileMaker Server address'],
    ['FMWEB_DATA_DATABASE', secrets.database, 'The FileMaker file name'],
    ['FMWEB_DATA_USERNAME', secrets.username, 'The FileMaker account name'],
    ['FMWEB_DATA_PASSWORD', secrets.password, 'The FileMaker password'],
    ['FMWEB_STAFF_ACCOUNTS', `staff=${secrets.staffPassword}:edit`, 'The staff password']
  ].map(([key, value, label]) => `${key}=${envValue(label!, value!)}`);
  return Buffer.from(lines.join('\n') + '\n');
}

function composeFile(project: string, tag: string): string {
  // The health check runs inside the container, so the portal's own port is never published.
  return `# Runs the portal and a web server that gets its HTTPS certificate automatically.
name: ${project}
services:
  portal:
    build:
      context: .
      dockerfile: runtime-next/Dockerfile
    image: ${project}:${tag}
    restart: unless-stopped
    env_file:
      - portal.env
    volumes:
      - intake-state:/portal/.fmweb-intake-state
    security_opt:
      - no-new-privileges:true
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
      interval: 5s
      timeout: 5s
      retries: 24
    logging: &logging
      driver: json-file
      options:
        max-size: 10m
        max-file: "3"
  web:
    image: ${CADDY_IMAGE}
    restart: unless-stopped
    depends_on:
      - portal
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - web-data:/data
      - web-config:/config
    logging: *logging
volumes:
  intake-state:
  web-data:
  web-config:
`;
}

function caddyFile(address: string, id: string): string {
  return `# Change this address if the website moves. HTTPS certificates are automatic.
${address} {
	encode gzip
	header /api/health ${RELEASE_HEADER} ${id}
	reverse_proxy portal:3000
}
`;
}

/** Runs once in the portal's image, on the server, before a release goes live. */
const CHECK_FILEMAKER = `// Signs in to FileMaker from this server and signs out again. Prints one word.
const base = (process.env.FMWEB_DATA_API_URL || '').replace(/\\/+$/, '');
const database = encodeURIComponent(process.env.FMWEB_DATA_DATABASE || '');
const account = Buffer.from(process.env.FMWEB_DATA_USERNAME + ':' + process.env.FMWEB_DATA_PASSWORD).toString('base64');
const say = (word) => console.log('filemaker=' + word);
// The portal refuses the same addresses, so the password never leaves here without HTTPS.
if (!/^https:/i.test(base) && process.env.FMWEB_ALLOW_INSECURE_DATA_API !== '1') {
  say('insecure');
  process.exit(0);
}
try {
  const url = base + '/databases/' + database + '/sessions';
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + account },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(20000)
  });
  const token = response.headers.get('x-fm-data-access-token');
  if (response.ok && token) {
    await fetch(url + '/' + encodeURIComponent(token), { method: 'DELETE', signal: AbortSignal.timeout(20000) }).catch(() => {});
    say('ok');
  } else {
    const code = (await response.json().catch(() => ({})))?.messages?.[0]?.code;
    say(/^\\d{1,5}$/.test(String(code)) ? 'code-' + code : 'http-' + response.status);
  }
} catch (error) {
  const code = String(error?.cause?.code || error?.name || '');
  say(/CERT|SELF_SIGNED|UNABLE_TO|ALTNAME/.test(code) ? 'certificate' : 'unreachable');
}
`;

function startHere(address: string, forms: string[], version: string): string {
  const example = address === PLACEHOLDER_ADDRESS;
  return `# Put this portal online

This folder has everything the website needs except your passwords.

## What you need

- A Linux server with Docker Engine 28 or later and Docker Compose. Amazon, Azure, DigitalOcean and
  most hosts offer one. To install Docker, follow https://docs.docker.com/engine/install/.
- At least 2 GB of memory on that server.
- Ports 80 and 443 open to the internet.
- A web address that points to the server${example ? '' : ` (this package uses \`${address}\`)`}.
- A FileMaker Server that the web server can reach over HTTPS, with a certificate from a public
  authority. FileMaker's built-in certificate does not work here.
- A FileMaker account only for the website, with the fmrest extended privilege and no more access than
  the forms need.

## Steps

1. ${example ? `Open \`Caddyfile\` and replace \`${PLACEHOLDER_ADDRESS}\` with your web address.` : `Check that \`Caddyfile\` has the right web address: \`${address}\`.`}
2. Copy \`.env.example\` to a new file named \`portal.env\` in this folder. Fill in the FileMaker address,
   file name, account and password, and \`FMWEB_STAFF_ACCOUNTS\`, for example
   \`FMWEB_STAFF_ACCOUNTS=staff=a-long-password:edit\`. Put a value in single quotes if it has \`$\`, \`#\`
   or spaces. \`DEPLOY.md\` says to keep real values out of the release folder. That is for running without
   Docker. Here the file belongs next to \`compose.yaml\`, and Docker does not copy it into the image.
3. Copy this folder to the server with \`scp -r\` or SFTP. Do not use plain FTP: it would send the
   passwords in \`portal.env\` without encryption. Web hosting that only accepts files cannot run a
   portal.
4. On the server, in this folder, run:

   \`\`\`sh
   chmod 600 portal.env
   docker compose build
   docker compose run --rm --no-deps -T -v "$PWD/check-filemaker.mjs:/tmp/check-filemaker.mjs:ro" portal node /tmp/check-filemaker.mjs
   \`\`\`

   The last line shows \`filemaker=ok\` when the website can sign in to FileMaker. If it shows anything
   else, check the address, file name, account and password in \`portal.env\`.
5. Start the website:

   \`\`\`sh
   docker compose up -d --wait
   \`\`\`

6. Open \`https://${address}/api/health\`. It shows \`"ok":true\` and \`"version":"${version}"\`.

Your pages:

${forms.map((id) => `- \`https://${address}/intake/${id}\``).join('\n')}

Staff sign in at \`https://${address}/staff/${forms[0] ?? '<form>'}\`.

## Update or go back

Unpack a newer package into its own folder, copy \`portal.env\` into it and run steps 4 to 6 there. To go
back, run them in the older folder. Submission receipts stay on the server either way. Never add
\`--volumes\` to \`docker compose down\`: it deletes those receipts.

\`DEPLOY.md\` has the full reference, including running without Docker.
`;
}

export interface HostedPackage {
  /** Names the release on the server: its version and what it holds. */
  tag: string;
  /** What its website answers in `RELEASE_HEADER`. */
  id: string;
  files: Map<string, Buffer>;
}

function digestOf(files: PackageFiles): string {
  const hash = createHash('sha256').update(CADDY_IMAGE);
  for (const name of [...files.keys()].sort()) {
    hash.update(name + '\0').update(createHash('sha256').update(files.get(name)!).digest());
  }
  return hash.digest('hex');
}

/** A verified release plus what a server needs to run it. Holds no passwords. */
export function hostedPackage(options: {
  files: PackageFiles;
  version: string;
  formIds: string[];
  site: string;
  address?: string;
  /** Where it is published, so the same version on another server is not mistaken for this one. */
  destination?: string;
}): HostedPackage {
  const { version, site } = options;
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(site)) throw new Error('Use a portable site name.');
  if (!/^[1-9]\d{0,15}$/.test(version)) throw new Error('The release version is not valid.');
  const address = options.address ?? PLACEHOLDER_ADDRESS;
  const files = new Map(options.files);
  const id = createHash('sha256')
    .update(`${digestOf(files)}\0${options.destination ?? ''}`)
    .digest('hex')
    .slice(0, 24);
  files.set('Caddyfile', Buffer.from(caddyFile(address, id)));
  files.set('check-filemaker.mjs', Buffer.from(CHECK_FILEMAKER));
  files.set('START-HERE.md', Buffer.from(startHere(address, options.formIds, version)));
  const tag = `${version}-${digestOf(files).slice(0, 12)}`;
  files.set('compose.yaml', Buffer.from(composeFile(`fmweb-${site}`, tag)));
  return { tag, id, files };
}

function assertPackagePath(name: string): void {
  if (
    !name ||
    name.startsWith('/') ||
    name.includes('\\') ||
    name.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new Error(`Unsafe package path: ${displayText(name)}`);
  }
}

/**
 * A plain ZIP. The date matters: Docker takes a file with the size and date it saw last time for
 * unchanged and keeps the old copy, so files that always had one fixed date could go online stale.
 */
export function zipFiles(files: PackageFiles, folder: string, date = new Date()): Buffer {
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate =
    ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const name of [...files.keys()].sort()) {
    assertPackagePath(name);
    const data = files.get(name)!;
    const path = Buffer.from(`${folder}/${name}`);
    const packed = deflateRawSync(data);
    // Shared by the local and central headers: version, UTF-8 names, deflate, date.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt16LE(dosTime, 6);
    common.writeUInt16LE(dosDate, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(path.length, 22);
    parts.push(Buffer.from([0x50, 0x4b, 3, 4]), common, path, packed);
    const tail = Buffer.alloc(14);
    // Regular file, readable by everyone, writable by its owner.
    tail.writeUInt32LE((0o100644 << 16) >>> 0, 6);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 3]), common, tail, path);
    offset += 4 + common.length + path.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, central, end]);
}

/** A POSIX (ustar) archive, which every Linux server's `tar` reads. Dated like the ZIP. */
export function tarFiles(files: PackageFiles, date = new Date()): Buffer {
  const seconds = Math.floor(date.getTime() / 1000);
  const blocks: Buffer[] = [];
  for (const name of [...files.keys()].sort()) {
    assertPackagePath(name);
    const data = files.get(name)!;
    let base = name;
    let prefix = '';
    if (Buffer.byteLength(base) > 100) {
      const cut = name.indexOf('/', Math.max(0, name.length - 101));
      prefix = name.slice(0, cut);
      base = name.slice(cut + 1);
    }
    if (Buffer.byteLength(base) > 100 || Buffer.byteLength(prefix) > 155) {
      throw new Error(`Package path is too long: ${displayText(name)}`);
    }
    const header = Buffer.alloc(512);
    header.write(base, 0);
    header.write('0000644\0' + '0000000\0' + '0000000\0', 100);
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    header.write(seconds.toString(8).padStart(11, '0') + '\0', 136);
    header.write('        ', 148);
    header.write('0', 156);
    header.write('ustar\x0000', 257);
    header.write(prefix, 345);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}
