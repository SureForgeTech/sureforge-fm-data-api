import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { PublishError, runCommand, type RunCommand } from './portalPublisher';

/** A server the website fits on, with the price DigitalOcean gives for it. */
export interface ServerPlan {
  slug: string;
  memoryGb: number;
  cpus: number;
  diskGb: number;
  /** US dollars, as DigitalOcean lists them. */
  monthly: number;
  regions: Array<{ slug: string; name: string }>;
}

export interface DigitalOceanOptions {
  /** Used for these requests only. It is never saved or logged. */
  token: string;
  fetch?: typeof fetch;
  run?: RunCommand;
  signal?: AbortSignal;
  waitMs?: number;
  attempts?: number;
}

const API = 'https://api.digitalocean.com/v2';
export const CONSOLE = 'https://cloud.digitalocean.com/droplets';
const SLUG = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** Docker's own installation steps for Ubuntu, run once when the server first starts. */
export const FIRST_START = `#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive
# Ubuntu looks for updates by itself at its first start, and apt does not wait for that to end.
# Without the option, apt calls an update that reached no server a success.
update() {
  n=0
  until apt-get -o APT::Update::Error-Mode=any update; do
    n=$((n + 1))
    [ "$n" -lt 30 ]
    sleep 10
  done
}
update
apt-get -o DPkg::Lock::Timeout=300 install -y ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL --retry 5 https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
cat >/etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "\${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
update
apt-get -o DPkg::Lock::Timeout=300 install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
`;

/** Words from DigitalOcean, without anything a dialog could show as a link or formatting. */
const words = (value: unknown) =>
  String(value)
    .replace(/[^\p{L}\p{N} .,'()/-]+/gu, ' ')
    .trim()
    .slice(0, 200);

type Json = Record<string, unknown>;
const list = (value: unknown): Json[] =>
  Array.isArray(value)
    ? value.filter((item): item is Json => !!item && typeof item === 'object')
    : [];

/** The order was sent, but nobody can say yet whether a server came of it. */
export class OrderUnclear extends PublishError {}

/** Creates one server in the user's own DigitalOcean account. It never changes or deletes any. */
export class DigitalOcean {
  private readonly fetch: typeof fetch;
  private readonly run: RunCommand;

  public constructor(private readonly options: DigitalOceanOptions) {
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(options.token)) {
      throw new PublishError('Enter your DigitalOcean access token. It is one long word.');
    }
    this.fetch = options.fetch ?? fetch;
    this.run = options.run ?? runCommand;
  }

  /** The three cheapest ordinary servers with enough memory and disk. */
  public async plans(): Promise<ServerPlan[]> {
    const [sizes, regions] = await Promise.all([
      this.request('GET', '/sizes?per_page=200'),
      this.request('GET', '/regions?per_page=200')
    ]);
    const names = new Map(
      list(regions.body.regions)
        .filter((region) => region.available === true && SLUG.test(String(region.slug)))
        .map((region) => [String(region.slug), words(region.name)])
    );
    const plans = list(sizes.body.sizes)
      .filter(
        (size) =>
          size.available === true &&
          /^s-[a-z0-9.-]{1,60}$/.test(String(size.slug)) &&
          Number(size.memory) >= 2048 &&
          Number(size.disk) >= 20 &&
          Number(size.price_monthly) > 0
      )
      .map((size) => ({
        slug: String(size.slug),
        memoryGb: Number(size.memory) / 1024,
        cpus: Number(size.vcpus),
        diskGb: Number(size.disk),
        monthly: Number(size.price_monthly),
        regions: (Array.isArray(size.regions) ? size.regions : [])
          .map(String)
          .filter((slug) => names.has(slug))
          .map((slug) => ({ slug, name: names.get(slug)! }))
      }))
      .filter((plan) => plan.regions.length)
      .sort((a, b) => a.monthly - b.monthly)
      .slice(0, 3);
    if (!plans.length) {
      throw new PublishError('DigitalOcean lists no server that fits right now. Try again later.');
    }
    return plans;
  }

  /** Makes the key once for this computer. The private half never leaves it. */
  public async key(folder: string): Promise<{ file: string; publicKey: string }> {
    const file = path.join(folder, 'digitalocean_ed25519');
    if (!(await stat(file).catch(() => undefined))) {
      await mkdir(folder, { recursive: true });
      const made = await this.run(
        'ssh-keygen',
        ['-q', '-t', 'ed25519', '-N', '', '-C', 'filemaker-portal', '-f', file],
        { timeoutMs: 30_000 }
      );
      if (made.code !== 0) throw new PublishError('This computer could not make an SSH key.');
    }
    const saved = await readFile(`${file}.pub`, 'utf8').catch(() => '');
    if (saved.trim()) return { file, publicKey: saved.trim() };
    // The public half can always be made again from the private one.
    const again = await this.run('ssh-keygen', ['-y', '-P', '', '-f', file], {
      timeoutMs: 30_000
    });
    if (again.code !== 0 || !again.stdout.startsWith('ssh-ed25519 ')) {
      throw new PublishError(`The SSH key at ${file} cannot be read. Move it away and try again.`);
    }
    return { file, publicKey: again.stdout.trim() };
  }

  /** Orders the server. From the moment this returns, DigitalOcean charges for it. */
  public async create(order: {
    plan: ServerPlan;
    region: string;
    name: string;
    publicKey: string;
  }): Promise<number> {
    if (!order.plan.regions.some(({ slug }) => slug === order.region)) {
      throw new PublishError('Choose a location that offers this server.');
    }
    const keyId = await this.accountKey(order.publicKey);
    let created;
    try {
      created = await this.request('POST', '/droplets', {
        name: order.name,
        region: order.region,
        size: order.plan.slug,
        image: 'ubuntu-24-04-x64',
        ssh_keys: [keyId],
        user_data: FIRST_START
      });
    } catch (error) {
      if (error instanceof PublishError && !(error instanceof NoAnswer)) throw error;
      throw new OrderUnclear(
        `DigitalOcean did not confirm the order, so a server may have been created. Check ${CONSOLE} before you try again.`
      );
    }
    const id = Number((created.body.droplet as Json | undefined)?.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new OrderUnclear(
        `DigitalOcean’s answer could not be read, so a server may have been created. Check ${CONSOLE} before you try again.`
      );
    }
    return id;
  }

  /** Waits until the server has its public address. */
  public async address(id: number): Promise<string> {
    const attempts = this.options.attempts ?? 60;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt) await new Promise((done) => setTimeout(done, this.options.waitMs ?? 5000));
      if (this.options.signal?.aborted) break;
      // One missed answer does not matter; the server exists either way.
      const answer = await this.request('GET', `/droplets/${id}`).catch(() => undefined);
      const droplet = answer?.body.droplet as Json | undefined;
      const open = list((droplet?.networks as Json | undefined)?.v4).find(
        (network) => network.type === 'public' && IPV4.test(String(network.ip_address))
      );
      if (droplet?.status === 'active' && open) return String(open.ip_address);
    }
    throw new PublishError(
      `Your server was created, but its address is not known yet. DigitalOcean charges for it until you delete it. Find its address at ${CONSOLE}/${id} and enter it under My server. The sign-in name and the key are already filled in.`
    );
  }

  private async accountKey(publicKey: string): Promise<number> {
    const same = (key: Json) =>
      String(key.public_key).split(' ').slice(0, 2).join(' ') ===
      publicKey.split(' ').slice(0, 2).join(' ');
    for (let page = 1; page <= 10; page++) {
      const known = await this.request('GET', `/account/keys?per_page=200&page=${page}`);
      const keys = list(known.body.ssh_keys);
      const found = keys.find(same);
      if (found) return this.keyId(found.id);
      if (keys.length < 200) break;
    }
    const added = await this.request('POST', '/account/keys', {
      name: 'FileMaker portal publishing',
      public_key: publicKey
    });
    return this.keyId((added.body.ssh_key as Json | undefined)?.id);
  }

  /** Without its key, nobody could sign in to the server. */
  private keyId(value: unknown): number {
    const id = Number(value);
    if (Number.isSafeInteger(id) && id > 0) return id;
    throw new PublishError(
      'DigitalOcean did not accept the SSH key, so no server was ordered. Try again later.'
    );
  }

  private async request(method: 'GET' | 'POST', route: string, body?: Json) {
    let response: Response;
    try {
      const timeout = AbortSignal.timeout(30_000);
      response = await this.fetch(API + route, {
        method,
        // The token must never follow a redirect to another address.
        redirect: 'error',
        headers: {
          authorization: `Bearer ${this.options.token}`,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {})
        },
        body: body && JSON.stringify(body),
        signal: this.options.signal ? AbortSignal.any([timeout, this.options.signal]) : timeout
      });
    } catch {
      throw new NoAnswer(
        this.options.signal?.aborted
          ? 'Creating the server was cancelled.'
          : 'DigitalOcean does not answer. Check your internet connection and try again.'
      );
    }
    const parsed = (await response.json().catch(() => ({}))) as unknown;
    const answer = parsed && typeof parsed === 'object' ? (parsed as Json) : {};
    if (response.ok) return { body: answer };
    // A timeout (408) does not say whether the request was carried out either.
    if (response.status >= 500 || response.status === 408)
      throw new NoAnswer('DigitalOcean has a problem. Try again later.');
    if (response.status === 401) {
      throw new PublishError(
        'DigitalOcean did not accept the access token. Check it, or make a new one.'
      );
    }
    if (response.status === 403) {
      throw new PublishError(
        'The access token is not allowed to do this. Make one with the permissions in the guide.'
      );
    }
    if (response.status === 429) {
      throw new PublishError('DigitalOcean asks to wait. Try again in a few minutes.');
    }
    const said = typeof answer.message === 'string' ? words(answer.message) : undefined;
    throw new PublishError(
      `DigitalOcean refused the request${said ? `: ${said}` : ` with status ${response.status}`}.`
    );
  }
}

/** The request may or may not have arrived. */
class NoAnswer extends PublishError {}
