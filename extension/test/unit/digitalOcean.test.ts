import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { DigitalOcean, FIRST_START } from '../../src/services/digitalOcean';

const token = 'dop_v1_fixture_fixture_fixture';
const size = (slug: string, monthly: number, extra = {}) => ({
  slug,
  memory: 2048,
  vcpus: 1,
  disk: 50,
  price_monthly: monthly,
  available: true,
  regions: ['nyc3', 'gone1'],
  ...extra
});
const offers = {
  'GET /sizes?per_page=200': {
    sizes: [
      size('s-4', 24),
      size('s-1vcpu-2gb', 12),
      size('s-small', 6, { memory: 1024 }),
      size('gpu-big', 8),
      size('s-off', 7, { available: false }),
      size('s-nowhere', 9, { regions: ['gone1'] })
    ]
  },
  'GET /regions?per_page=200': {
    regions: [
      { slug: 'nyc3', name: 'New York 3', available: true },
      { slug: 'gone1', name: 'Gone 1', available: false }
    ]
  }
};
const publicKey = 'ssh-ed25519 AAAAfixture filemaker-portal';

function cloud(answers: Record<string, unknown>) {
  const calls: Array<{ key: string; init: RequestInit }> = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const key = `${init.method} ${url.replace('https://api.digitalocean.com/v2', '')}`;
    calls.push({ key, init });
    const answer = answers[key];
    if (answer instanceof Response) return answer;
    if (answer === undefined) throw new TypeError('fetch failed');
    return Response.json(answer);
  });
  return {
    calls,
    api: new DigitalOcean({
      token,
      fetch: fetch as unknown as typeof globalThis.fetch,
      waitMs: 0,
      attempts: 3
    })
  };
}

describe('DigitalOcean', () => {
  it('orders nothing without a usable key', async () => {
    const { api, calls } = cloud({
      ...offers,
      'GET /account/keys?per_page=200&page=1': { ssh_keys: [] },
      'POST /account/keys': { ssh_key: {} }
    });
    const [plan] = await api.plans();
    await expect(api.create({ plan: plan!, region: 'nyc3', name: 'x', publicKey })).rejects.toThrow(
      /no server was ordered/
    );
    expect(calls.some(({ key }) => key === 'POST /droplets')).toBe(false);
  });

  it('makes the public half of its key again when that is missing', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'fmweb-key-'));
    try {
      const api = new DigitalOcean({ token });
      const made = await api.key(folder);
      const again = async () => (await api.key(folder)).publicKey.split(' ').slice(0, 2);
      rmSync(`${made.file}.pub`);
      expect(await again()).toEqual(made.publicKey.split(' ').slice(0, 2));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('offers the cheapest servers that fit, only where they are available', async () => {
    const plans = await cloud(offers).api.plans();
    expect(plans.map(({ slug, monthly }) => [slug, monthly])).toEqual([
      ['s-1vcpu-2gb', 12],
      ['s-4', 24]
    ]);
    expect(plans[0]!.regions).toEqual([{ slug: 'nyc3', name: 'New York 3' }]);
  });

  it('orders exactly the chosen server and sends the token only to DigitalOcean', async () => {
    const { api, calls } = cloud({
      ...offers,
      'GET /account/keys?per_page=200&page=1': { ssh_keys: [] },
      'POST /account/keys': { ssh_key: { id: 7 } },
      'POST /droplets': { droplet: { id: 42 } }
    });
    const [plan] = await api.plans();
    await expect(
      api.create({ plan: plan!, region: 'nyc3', name: 'portal.example.com', publicKey })
    ).resolves.toBe(42);
    const { init } = calls.at(-1)!;
    expect(JSON.parse(String(init.body))).toEqual({
      name: 'portal.example.com',
      region: 'nyc3',
      size: 's-1vcpu-2gb',
      image: 'ubuntu-24-04-x64',
      ssh_keys: [7],
      user_data: FIRST_START
    });
    expect(calls.every((call) => call.init.redirect === 'error')).toBe(true);
    await expect(
      api.create({ plan: plan!, region: 'gone1', name: 'x', publicKey })
    ).rejects.toThrow(/location/);
  });

  it('uses the key again when the account already has it', async () => {
    const { api, calls } = cloud({
      ...offers,
      'GET /account/keys?per_page=200&page=1': {
        ssh_keys: [{ id: 9, public_key: 'ssh-ed25519 AAAAfixture other-name' }]
      },
      'POST /droplets': { droplet: { id: 42 } }
    });
    const [plan] = await api.plans();
    await api.create({ plan: plan!, region: 'nyc3', name: 'x', publicKey });
    expect(JSON.parse(String(calls.at(-1)!.init.body)).ssh_keys).toEqual([9]);
  });

  it.each([
    ['no answer', undefined, /may have been created/],
    ['a server error', new Response('{}', { status: 500 }), /may have been created/],
    ['a timed-out request', new Response('{}', { status: 408 }), /may have been created/],
    ['an answer without a number', {}, /may have been created/],
    [
      'a refusal',
      Response.json({ message: 'Droplet limit [reached](x)' }, { status: 422 }),
      /refused the request: Droplet limit/
    ]
  ])('is honest about an order that ended with %s', async (_name, answer, message) => {
    const { api } = cloud({
      ...offers,
      'GET /account/keys?per_page=200&page=1': { ssh_keys: [{ id: 9, public_key: publicKey }] },
      'POST /droplets': answer
    });
    const [plan] = await api.plans();
    await expect(api.create({ plan: plan!, region: 'nyc3', name: 'x', publicKey })).rejects.toThrow(
      message
    );
  });

  it('waits for the public address, and says that a slow server still costs money', async () => {
    const droplet = (status: string, type: string) => ({
      droplet: { status, networks: { v4: [{ type, ip_address: '203.0.113.20' }] } }
    });
    await expect(
      cloud({ 'GET /droplets/42': droplet('active', 'public') }).api.address(42)
    ).resolves.toBe('203.0.113.20');
    for (const answer of [droplet('new', 'public'), droplet('active', 'private'), undefined]) {
      await expect(cloud({ 'GET /droplets/42': answer }).api.address(42)).rejects.toThrow(
        /charges for it until you delete it.*droplets\/42/
      );
    }
  });

  it.each([
    [401, /did not accept the access token/],
    [403, /not allowed/],
    [429, /asks to wait/]
  ])('explains status %s without repeating the token', async (status, message) => {
    const error = await cloud({
      ...offers,
      'GET /sizes?per_page=200': new Response('{}', { status })
    })
      .api.plans()
      .catch((caught: unknown) => caught as Error);
    expect((error as Error).message).toMatch(message);
    expect((error as Error).message).not.toContain(token);
    expect(() => new DigitalOcean({ token: 'two words' })).toThrow(/access token/);
  });
});
