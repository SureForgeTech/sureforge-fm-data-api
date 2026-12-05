// Checks the real FMClient against a real FileMaker Server. Run from extension/:
//
//   FM_SERVER=https://fm.example.com FM_DATABASE=MyTest FM_ACCOUNT=tester \
//   FM_PASSWORD=... npm run real:check
//
// On macOS the password can come from the login keychain instead of FM_PASSWORD:
//   FM_KEYCHAIN_SERVICE=<service name of a generic password whose account is FM_ACCOUNT>
//
// Read-only by default. FM_WRITE=1 also creates one clearly marked record, edits it, tries a
// stale edit, and deletes it again. Use a TEST database. The report never prints record values,
// the password or a session token. FM_LAYOUT picks the layout (default: the first one listed);
// FM_TEXT_FIELD picks the text field the find and write checks use (default: the first text field).
// FM_HIDE_SERVER=1 hides the server address in the report.
// The wrong-password probe counts as one failed sign-in on accounts with lockout.
// Set FM_SKIP_BAD_PASSWORD=1 to skip that probe.
import { execFileSync } from 'node:child_process';

import { FMClient } from '../../src/services/fmClient';
import { SecretStore } from '../../src/services/secretStore';
import { InMemorySecretStorage } from '../unit/mocks';

const env = process.env;
const need = (name) => {
  const value = env[name];
  if (!value) {
    console.error(`Set ${name}. See the top of test/real-server/real-check.mjs.`);
    process.exit(2);
  }
  return value;
};
const server = need('FM_SERVER').replace(/\/+$/, '');
const database = need('FM_DATABASE');
const account = need('FM_ACCOUNT');
const password =
  env.FM_PASSWORD ??
  (env.FM_KEYCHAIN_SERVICE
    ? execFileSync(
        'security',
        ['find-generic-password', '-s', env.FM_KEYCHAIN_SERVICE, '-a', account, '-w'],
        { encoding: 'utf8' }
      ).replace(/\n$/, '')
    : undefined);
if (!password) {
  console.error('Set FM_PASSWORD or FM_KEYCHAIN_SERVICE.');
  process.exit(2);
}
const allowWrite = env.FM_WRITE === '1';
const marker = 'ZZ SureForge real-check (safe to delete)';

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });
const note = (name, detail) => results.push({ name, note: true, detail });
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const failure = async (action) => {
  try {
    await action();
    return undefined;
  } catch (error) {
    return error;
  }
};
// A failure summary that cannot carry record values or secrets.
const brief = (error) =>
  error
    ? `status=${error.status ?? '-'} code=${error.code ?? '-'} kind=${error.kind ?? '-'}`
    : 'no error';

async function makeClient(secret) {
  const secrets = new SecretStore(new InMemorySecretStorage());
  await secrets.setPassword('real', secret);
  const client = new FMClient(secrets, logger, 20000);
  const profile = {
    id: 'real',
    name: 'Real server check',
    authMode: 'direct',
    serverUrl: server,
    database,
    username: account,
    apiBasePath: '/fmi/data',
    apiVersionPath: 'vLatest'
  };
  return { client, profile, secrets };
}

const api = `${server}/fmi/data/vLatest/databases/${encodeURIComponent(database)}`;
// Raw probe of whether a session token is still accepted. Returns the HTTP status and FileMaker code.
async function tokenProbe(token) {
  const response = await fetch(`${api}/layouts`, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'manual'
  });
  const body = await response.json().catch(() => undefined);
  return { status: response.status, code: body?.messages?.[0]?.code };
}

async function runChecks() {
  {
    const info = await fetch(`${server}/fmi/data/vLatest/productInfo`, { redirect: 'manual' });
    const body = await info.json().catch(() => undefined);
    const product = body?.response?.productInfo ?? {};
    check('productInfo answers without signing in', info.status === 200 && body?.messages?.[0]?.code === '0');
    note('productInfo', `name=${product.name ?? '-'} version=${product.version ?? 'not reported'} build=${product.buildDate ?? 'not reported'}`);
  }

  if (env.FM_SKIP_BAD_PASSWORD === '1') {
    note('wrong password check', 'skipped (FM_SKIP_BAD_PASSWORD=1)');
  } else {
    const { client, profile } = await makeClient(`${password}-wrong`);
    const error = await failure(() => client.createSession(profile));
    check('a wrong password gives a readable error', error && /password|account|212/i.test(String(error.message)), brief(error));
    note('wrong password shape', brief(error));
  }

  const { client, profile } = await makeClient(password);
  const firstToken = await client.createSession(profile);
  check('sign-in returns a token', typeof firstToken === 'string' && firstToken.length > 20);

  const layouts = await client.listLayouts(profile);
  check('lists layouts', Array.isArray(layouts) && layouts.length > 0, `${layouts.length} layouts`);
  const scripts = await client.listScripts(profile);
  check('lists scripts', Array.isArray(scripts), `${scripts.length} scripts`);

  const layout = env.FM_LAYOUT ?? layouts[0];
  const metadata = await client.getLayoutMetadata(profile, layout);
  const fields = Array.isArray(metadata.fieldMetaData) ? metadata.fieldMetaData : [];
  check('layout metadata lists fields', fields.length > 0, `${fields.length} fields`);
  const textField =
    env.FM_TEXT_FIELD ??
    fields.find((field) => field.result === 'text' && field.type === 'normal' && !field.global)?.name;
  check('found a text field to search on', Boolean(textField));

  const page1 = await client.listRecords(profile, layout, { limit: 2, offset: 1 });
  const total = Number(page1.dataInfo?.totalRecordCount ?? 0);
  check('reads the first page of records', page1.data.length <= 2 && page1.data.every((r) => r.recordId && r.fieldData));
  note('record count', `total=${total}`);
  if (total >= 3) {
    const page2 = await client.listRecords(profile, layout, { limit: 2, offset: 3 });
    const ids1 = new Set(page1.data.map((r) => r.recordId));
    check('the second page holds different records', page2.data.length > 0 && page2.data.every((r) => !ids1.has(r.recordId)));
  }
  const beyond = await failure(() => client.listRecords(profile, layout, { limit: 1, offset: total + 100 }));
  note('offset past the last record', beyond ? brief(beyond) : 'empty result, no error');

  if (page1.data[0]) {
    const one = await client.getRecord(profile, layout, page1.data[0].recordId);
    check('reads one record by id', one.recordId === page1.data[0].recordId && typeof one.modId === 'string');
    const portals = Object.keys(one.portalData ?? {});
    note('portals on the layout', `${portals.length}`);
  }

  if (textField) {
    const all = await client.findRecords(profile, layout, { query: [{ [textField]: '*' }], limit: 5 });
    check('a find with matches returns records', all.data.length > 0, `found=${all.dataInfo?.foundCount}`);
    const sorted = await client.findRecords(profile, layout, {
      query: [{ [textField]: '*' }],
      sort: [{ fieldName: textField, sortOrder: 'descend' }],
      limit: 5
    });
    const values = sorted.data.map((r) => String(r.fieldData[textField] ?? ''));
    check('a sorted find comes back in order', values.every((v, i) => i === 0 || values[i - 1].localeCompare(v, undefined, { sensitivity: 'base' }) >= 0));
    const none = await failure(async () => {
      const result = await client.findRecords(profile, layout, { query: [{ [textField]: '==zz-no-such-value-7f3a9c' }], limit: 5 });
      check('a find with no matches returns an empty list', result.data.length === 0);
    });
    if (none) check('a find with no matches returns an empty list', false, brief(none));
    const raw = await fetch(`${api}/layouts/${encodeURIComponent(layout)}/_find`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${firstToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: [{ [textField]: '==zz-no-such-value-7f3a9c' }], limit: 1 })
    });
    const rawBody = await raw.json().catch(() => undefined);
    note('no-match find, as the server answers it', `HTTP ${raw.status}, FileMaker code ${rawBody?.messages?.[0]?.code}`);
    const omit = await client.findRecords(profile, layout, { query: [{ [textField]: '==zz-no-such-value-7f3a9c', omit: 'true' }], limit: 1 });
    check('an omit-only find returns the other records', Number(omit.dataInfo?.foundCount ?? 0) === total, `found=${omit.dataInfo?.foundCount} total=${total}`);
    const emptyFind = await failure(() => client.findRecords(profile, layout, { query: [{}], limit: 1 }));
    note('empty find', brief(emptyFind));
  }

  const missing = await failure(() => client.getLayoutMetadata(profile, 'zz no such layout 7f3a9c'));
  check('an unknown layout gives a readable error', missing && String(missing.message).length > 0, brief(missing));
  note('unknown layout shape', brief(missing));
  const dotted = await failure(() => client.getRecord(profile, layout, '..'));
  check('a record id of ".." is refused before any request', dotted && dotted.status === undefined, brief(dotted));
  const noRecord = await failure(() => client.getRecord(profile, layout, '999999999'));
  note('unknown record id shape', brief(noRecord));

  // Connecting again must close the session it replaces.
  const secondToken = await client.createSession(profile);
  check('connecting again gives a new token', secondToken !== firstToken);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const oldProbe = await tokenProbe(firstToken);
  check('the replaced session was closed on the server', oldProbe.status === 401, `HTTP ${oldProbe.status}, code ${oldProbe.code}`);
  note('closed token shape', `HTTP ${oldProbe.status}, FileMaker code ${oldProbe.code}`);

  // A session closed behind the client's back is renewed once, without an error.
  await fetch(`${api}/sessions/${secondToken}`, { method: 'DELETE' });
  const renewed = await failure(() => client.listLayouts(profile));
  check('a session that expired on the server is renewed for you', !renewed, brief(renewed));

  if (allowWrite && textField) {
    const created = await client.createRecord(profile, layout, { [textField]: marker });
    check('creates a record', Boolean(created.recordId));
    try {
      const loaded = await client.getRecord(profile, layout, created.recordId);
      check('the created record reads back as saved', loaded.fieldData[textField] === marker);
      const edited = await client.editRecord(profile, layout, created.recordId, { [textField]: `${marker} edited` }, undefined, { modId: loaded.modId });
      check('edits the record with its modification id', Boolean(edited.modId) && edited.modId !== loaded.modId);
      const stale = await failure(() => client.editRecord(profile, layout, created.recordId, { [textField]: `${marker} stale` }, undefined, { modId: loaded.modId }));
      check('an edit from a stale copy is refused', stale && String(stale.code) === '306', brief(stale));
      note('stale edit shape', brief(stale));
      const found = await client.findRecords(profile, layout, { query: [{ [textField]: `==${marker} edited` }], limit: 5 });
      check('finds the record by its exact text', found.data.some((r) => r.recordId === created.recordId));
    } finally {
      const cleanup = await failure(() => client.deleteRecord(profile, layout, created.recordId));
      if (cleanup) {
        check('deletes the record again', false, `Delete the test record with text starting with "${marker}" by hand.`);
      } else {
        const gone = await failure(() => client.getRecord(profile, layout, created.recordId));
        check('deletes the record again', gone && String(gone.code) === '101', brief(gone));
      }
    }
  } else {
    note('write checks', 'skipped (set FM_WRITE=1 to run them on a test database)');
  }

  const lastToken = await client.createSession(profile);
  await client.deleteSession(profile);
  const closed = await tokenProbe(lastToken);
  check('signing out closes the session on the server', closed.status === 401, `HTTP ${closed.status}, code ${closed.code}`);
}

async function main() {
  const started = new Date().toISOString();
  let crashed;
  try {
    await runChecks();
  } catch (error) {
    crashed = error;
  }
  const { host, hostname } = new URL(server);
  const hiddenHost = env.FM_HIDE_SERVER === '1'
    ? new RegExp(hostname.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&') + '(?::\\d+)?', 'gi')
    : undefined;
  const print = (line) => console.log(hiddenHost ? line.replace(hiddenHost, '<server>') : line);
  print(`# Real-server check, ${started}`);
  print(`Server: ${host}  Node: ${process.version}  Writes: ${allowWrite ? 'yes' : 'no'}`);
  for (const row of results) {
    if (row.note) print(`- note: ${row.name}: ${row.detail}`);
    else print(`- ${row.ok ? 'PASS' : 'FAIL'}: ${row.name}${row.detail ? ` (${row.detail})` : ''}`);
  }
  const failed = results.filter((row) => !row.note && !row.ok).length;
  if (crashed) print(`- STOPPED: ${brief(crashed)}. Review the last check and your test server settings, then try again.`);
  print(`${results.filter((row) => !row.note).length - failed} passed, ${failed} failed${crashed ? ', stopped early' : ''}`);
  process.exit(failed || crashed ? 1 : 0);
}

void main();
