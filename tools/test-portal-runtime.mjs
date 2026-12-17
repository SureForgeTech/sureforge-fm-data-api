import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Run after npm ci and the shared build. Use the real production build and a loopback stub.
const repo = fileURLToPath(new URL('..', import.meta.url));
const root = await mkdtemp(path.join(repo, '.portal-runtime-test-'));
const cwd = path.join(root, 'runtime-next');
const next = path.join(repo, 'node_modules/next/dist/bin/next');
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('FMWEB_'))
);
Object.assign(env, { NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' });
const metadata = path.join(root, 'portal.meta.json');
let upstreamCalls = 0;
const createdRecords = [];
let loseCreateResponse = false;
let submissionScripts = 0;
const upstream = createServer((request, response) => {
  upstreamCalls += 1;
  if (request.method === 'POST' && request.url.endsWith('/records')) {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      createdRecords.push(JSON.parse(body).fieldData);
      if (loseCreateResponse) {
        loseCreateResponse = false;
        response.destroy();
      } else {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ messages: [{ code: '0' }], response: { recordId: String(createdRecords.length) } }));
      }
    });
    return;
  }
  if (request.url.includes('/scripts/')) submissionScripts += 1;
  response.setHeader('Content-Type', 'application/json');
  response.end(
    JSON.stringify({
      messages: [{ code: '0' }],
      response: request.method === 'POST' ? { token: 'synthetic' } : { data: [] }
    })
  );
});

async function withPortal(account, run) {
  const server = spawn(process.execPath, [next, 'start', '-H', '127.0.0.1', '-p', '0'], {
    cwd,
    env: { ...env, ...account },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = once(server, 'close');
  let output = '';
  server.stdout.on('data', (bytes) => {
    output += bytes;
  });
  server.stderr.on('data', (bytes) => {
    output += bytes;
  });
  let origin;
  try {
    for (let tries = 0; tries < 200 && server.exitCode === null; tries += 1) {
      origin = /http:\/\/127\.0\.0\.1:[1-9][0-9]*/.exec(output)?.[0];
      if (origin && output.includes('Ready')) break;
      await delay(50);
    }
    assert.ok(origin && output.includes('Ready'), output);
    await run((url, options) =>
      fetch(origin + url, { ...options, signal: AbortSignal.timeout(5000) }), origin
    );
  } catch (error) {
    if (output) console.error(output);
    throw error;
  } finally {
    server.kill();
    await closed;
  }
}

async function health(fetchPortal, status, version) {
  const before = upstreamCalls;
  const response = await fetchPortal('/api/health');
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { ok: status === 200, version });
  assert.equal(upstreamCalls, before);
}

try {
  for (const file of [
    'app',
    'lib',
    'next.config.ts',
    'next-env.d.ts',
    'package.json',
    'proxy.ts',
    'tsconfig.json'
  ]) {
    await cp(path.join(repo, 'runtime-next', file), path.join(cwd, file), {
      recursive: true,
      filter: (src) => !src.endsWith('.test.ts')
    });
  }
  await writeFile(metadata, JSON.stringify({ version: '1', environmentId: 'synthetic' }));
  execFileSync(process.execPath, [next, 'build'], { cwd, env, stdio: 'inherit' });

  const fixture = path.join(root, 'fixture.cjs');
  await build({
    entryPoints: [path.join(repo, 'shared/src/intake-starters.ts')],
    outfile: fixture,
    bundle: true,
    platform: 'node',
    format: 'cjs'
  });
  const { eventRegistrationExample, feedbackRequestExample, suggestionBoxExample } = (await import(pathToFileURL(fixture))).default;
  const example = eventRegistrationExample();
  const feedback = feedbackRequestExample();
  const suggestions = suggestionBoxExample();
  const layoutDir = path.join(root, 'intake-layouts');
  const formDir = path.join(root, 'intakes');
  await mkdir(layoutDir);
  await mkdir(formDir);
  const saveMapping = async (source, id) => {
    await writeFile(
      path.join(layoutDir, id + '.layout.json'),
      JSON.stringify({ ...source, id, fmLayoutName: 'Synthetic Registrations' })
    );
    return id;
  };
  const registrationLayout = await saveMapping(example.layout, 'e4426c4a-22a7-4863-b5cf-1b2e6bca93af');
  const feedbackLayout = await saveMapping(feedback.layout, 'b4ccd005-941a-4e50-8c2d-99e4905b12d6');
  const suggestionLayout = await saveMapping(suggestions.layout, '60e34835-676f-4c3f-ae7f-68b1706b7d43');
  const save = (id, access, updates = {}) =>
    writeFile(
      path.join(formDir, id + '.intake.json'),
      JSON.stringify({
        ...example.definition,
        layoutId: registrationLayout,
        ...updates,
        id,
        views: updates.views ?? { list: { fields: ['name'], access } }
      })
    );
  await save('public-form', 'public');
  await save('staff-form', 'staff', {
    description: 'A custom form description.',
    submitLabel: 'Send request',
    successMessage: 'We will contact you tomorrow.',
    fields: example.definition.fields.map((field) => field.id === 'notes'
      ? { ...field, helpText: 'Include your preferred contact time.' }
      : field)
  });
  await save('event-registration', 'staff', { postSubmitScript: { name: 'Synthetic follow-up' } });
  await save('feedback-request', 'staff', { ...feedback.definition, layoutId: feedbackLayout });
  await save('suggestion-box', 'public', { ...suggestions.definition, layoutId: suggestionLayout });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const account = {
    FMWEB_DATA_API_URL: 'http://127.0.0.1:' + upstream.address().port,
    FMWEB_DATA_DATABASE: 'Synthetic',
    FMWEB_DATA_USERNAME: 'synthetic',
    FMWEB_DATA_PASSWORD: 'synthetic',
    FMWEB_LIST_MAX_PER_MINUTE: '2',
    FMWEB_INTAKE_STATE_DIR: path.join(root, 'intake-state')
  };

  // An incomplete previous configuration still exposes the running version at the public probe.
  await withPortal({ FMWEB_DATA_API_URL: account.FMWEB_DATA_API_URL }, (probe) =>
    health(probe, 503, '1')
  );
  await withPortal(account, async (probe) => {
    await writeFile(metadata, '{"version":"2"}');
    // First health request occurs after the edit, so a lazy route snapshot cannot pass.
    await health(probe, 200, '1');

    for (const id of ['event-registration', 'feedback-request']) {
      const starterPage = await (await probe('/intake/' + id)).text();
      assert.match(starterPage, /Thank you\. Your submission has been received\./);
      assert.doesNotMatch(starterPage, /No FileMaker record was created|This private preview does not contact a FileMaker server|with sample data|Use invented information in this sample/);
    }
    const suggestionPage = await (await probe('/intake/suggestion-box')).text();
    assert.match(suggestionPage, /Shown publicly\./);
    assert.doesNotMatch(suggestionPage, /Use invented information in this sample/);
    const customPage = await (await probe('/intake/staff-form')).text();
    assert.match(customPage, /We will contact you tomorrow\./);
    assert.match(customPage, /A custom form description\./);
    assert.match(customPage, /Send request/);
    assert.match(customPage, /Include your preferred contact time\./);

    assert.equal((await probe('/api/portal/staff-form')).status, 401);
    assert.equal((await probe('/api/portal/unknown')).status, 404);
    assert.equal((await probe('/api/portal/public-form/record/r1')).status, 404);
    assert.equal((await probe('/api/portal/public-form', { method: 'OPTIONS' })).status, 204);
    assert.equal((await probe('/portal/public-form', { method: 'OPTIONS' })).status, 400);
    assert.equal(upstreamCalls, 0);

    // The staff API and HTML page must continue using the same snapshot as the proxy.
    await save('staff-form', 'public');
    assert.equal((await probe('/api/portal/staff-form')).status, 401);
    assert.match(await (await probe('/portal/staff-form')).text(), /Staff sign-in is required/);
    assert.equal(upstreamCalls, 0);

    assert.match(await (await probe('/portal/public-form')).text(), /No records yet/);
    const records = await probe('/api/portal/public-form');
    assert.equal(records.status, 200);
    assert.deepEqual((await records.json()).records, []);
    assert.ok(upstreamCalls > 0);
    const flight = await probe('/portal/public-form?_rsc=synthetic', { headers: { RSC: '1' } });
    assert.equal(flight.status, 429);
    // A dynamic App Router page can still render on POST.
    assert.equal((await probe('/portal/public-form', { method: 'POST' })).status, 429);
    const limited = await probe('/api/portal/public-form', { method: 'HEAD' });
    assert.equal(limited.status, 429);
    assert.match(limited.headers.get('retry-after'), /^[1-9][0-9]*$/);
    assert.equal((await probe('/api/portal/staff-form')).status, 401);
    await health(probe, 200, '1');
  });
  await withPortal(account, (probe) => health(probe, 200, '1'));
  execFileSync(process.execPath, [next, 'build'], { cwd, env, stdio: 'inherit' });
  await withPortal(account, (probe) => health(probe, 200, '2'));
  const lost = randomUUID();
  const accepted = randomUUID();
  const submit = (probe, origin, submissionId, name = 'Synthetic attendee') =>
    probe('/api/intake/event-registration', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ submissionId, values: { name, email: 'sample@example.test', session: 'Morning' } })
    });

  loseCreateResponse = true;
  await withPortal(account, async (probe, origin) => {
    const result = await submit(probe, origin, lost);
    assert.equal(result.status, 409);
    assert.deepEqual(await result.json(), { status: 'uncertain' });
    assert.equal(createdRecords.length, 1, 'FileMaker committed before losing the reply');
    const saved = await submit(probe, origin, accepted);
    assert.equal(saved.status, 201);
    assert.equal((await saved.json()).receipt, 'fm-2');
    assert.equal(submissionScripts, 1);
  });
  await withPortal(account, async (probe, origin) => {
    const retry = await submit(probe, origin, lost);
    assert.equal(retry.status, 409);
    assert.deepEqual(await retry.json(), { status: 'uncertain' });
    const replay = await submit(probe, origin, accepted.toUpperCase());
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), { status: 'accepted', receipt: 'fm-2' });
    const conflict = await submit(probe, origin, accepted, 'Changed answer');
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { status: 'conflict' });
    assert.equal(createdRecords.length, 2, 'a restart must not send another create for either submission');
    assert.equal(submissionScripts, 1, 'a restarted replay must not run the script again');
  });
  console.log('Production portal health, record reads, and lost-response restart checks passed.');
} finally {
  upstream.close();
  await rm(root, { recursive: true, force: true });
}
