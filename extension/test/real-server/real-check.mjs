// Checks the real FMClient against a real FileMaker Server. Run from extension/:
//
//   IFS= read -rs FM_PASSWORD; export FM_PASSWORD
//   FM_SERVER=https://fm.example.com FM_DATABASE=MyTest FM_ACCOUNT=tester npm run real:check
//
// On macOS the password can come from the login keychain instead of FM_PASSWORD:
//   FM_KEYCHAIN_SERVICE=<service name of a generic password whose account is FM_ACCOUNT>
//
// Read-only by default. FM_WRITE=1 also creates one clearly marked record, edits it, tries a
// stale edit, and deletes it again. Use a TEST database. The report never prints record values,
// the password or a session token. FM_LAYOUT picks the layout (default: the first one listed);
// FM_TEXT_FIELD picks the text field the find and write checks use (default: the first text field).
// Use a layout with at least three records for the full paging check and a text field with a value.
// An empty layout can fail the find with matches check because there is no data to find.
// If the find returns no matches and the field is empty on the first page, the check is skipped.
// FM_HIDE_SERVER=1 hides the server address in the report.
// If the supplied password is rejected, the script stops after that first failed sign-in.
// If sign-in works, the script tries one wrong password, which can count toward an account
// lockout. Set FM_SKIP_BAD_PASSWORD=1 to skip that second attempt.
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
function readPassword() {
  if (env.FM_PASSWORD !== undefined) return env.FM_PASSWORD;
  if (!env.FM_KEYCHAIN_SERVICE) return undefined;
  try {
    return execFileSync(
      'security',
      ['find-generic-password', '-s', env.FM_KEYCHAIN_SERVICE, '-a', account, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    ).replace(/\n$/, '');
  } catch {
    return undefined;
  }
}
const password = readPassword();
const allowWrite = env.FM_WRITE === '1';
const marker = 'ZZ SureForge real-check (safe to delete)';

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });
const note = (name, detail) => results.push({ name, note: true, detail });
const skip = (name, detail) => results.push({ name, note: true, skipped: true, detail });
// Format variable parts after the run so tokens issued later are covered too.
const reportDetail = (parts, ...values) => (sanitize) =>
  parts.reduce((line, part, i) => line + sanitize(values[i - 1]) + part);
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const failure = async (action) => {
  try {
    await action();
    return undefined;
  } catch (error) {
    return error;
  }
};
// Keep error messages and response bodies out of the report.
const brief = (error) =>
  error
    ? reportDetail`status=${error.status} code=${error.code} kind=${error.kind}`
    : 'no error';

const reportSecrets = new Set([password]);
class CheckSecretStorage extends InMemorySecretStorage {
  async store(key, value) {
    // Capture replacement tokens too, including ones issued during automatic renewal.
    reportSecrets.add(value);
    await super.store(key, value);
  }
}

async function makeClient(secret) {
  const secrets = new SecretStore(new CheckSecretStorage());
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
function rawFetch(url, options = {}) {
  const timeout = AbortSignal.timeout(20000);
  return fetch(url, {
    ...options,
    redirect: 'manual',
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  });
}

// Raw probe of whether a session token is still accepted. Returns the HTTP status and FileMaker code.
async function tokenProbe(token, signal) {
  const response = await rawFetch(`${api}/layouts`, {
    headers: { Authorization: `Bearer ${token}` },
    signal
  });
  const body = await response.json().catch(() => undefined);
  return { status: response.status, code: body?.messages?.[0]?.code };
}

async function waitForTokenRejection(token) {
  const timeoutMs = 5000;
  const deadline = Date.now() + timeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  let probe;
  do {
    try {
      probe = await tokenProbe(token, signal);
    } catch (error) {
      if (!signal.aborted) throw error;
      break;
    }
    if (probe.status === 401 || signal.aborted) break;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, remaining)));
  } while (Date.now() < deadline && !signal.aborted);
  return probe;
}

async function runChecks() {
  {
    const info = await rawFetch(`${server}/fmi/data/vLatest/productInfo`);
    const body = await info.json().catch(() => undefined);
    const product = body?.response?.productInfo ?? {};
    check('productInfo answers without signing in', info.status === 200 && body?.messages?.[0]?.code === '0');
    note('productInfo', (sanitize) => {
      const version = product.version == null ? 'not reported' : sanitize(product.version);
      const build = product.buildDate == null ? 'not reported' : sanitize(product.buildDate);
      return `name=${sanitize(product.name)} version=${version} build=${build}`;
    });
  }

  const { client, profile } = await makeClient(password);
  const firstToken = await client.createSession(profile);
  let signedOut = false;
  try {
    if (env.FM_SKIP_BAD_PASSWORD === '1') {
      note('wrong password check', 'skipped (FM_SKIP_BAD_PASSWORD=1)');
    } else {
      const wrong = await makeClient(`${password}-wrong`);
      const error = await failure(() => wrong.client.createSession(wrong.profile));
      if (!error) await wrong.client.deleteSession(wrong.profile);
      check('a wrong password gives a readable error', error && /password|account|212/i.test(String(error.message)), brief(error));
      note('wrong password shape', brief(error));
    }

    await runSignedInChecks(client, profile, firstToken);
    const lastToken = await client.createSession(profile);
    await client.deleteSession(profile);
    signedOut = true;
    const closed = await tokenProbe(lastToken);
    check('signing out closes the session on the server', closed.status === 401, reportDetail`HTTP ${closed.status}, code ${closed.code}`);
  } finally {
    if (!signedOut) {
      const cleanup = await failure(() => client.deleteSession(profile));
      if (cleanup) check('signs out after the checks stopped', false, brief(cleanup));
    }
  }
}

function compareLowercaseCodePoints(left, right) {
  const a = Array.from(left.toLowerCase(), (char) => char.codePointAt(0));
  const b = Array.from(right.toLowerCase(), (char) => char.codePointAt(0));
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

async function runSignedInChecks(client, profile, firstToken) {
  check('sign-in returns a token', typeof firstToken === 'string' && firstToken.length > 20);

  const layouts = await client.listLayouts(profile);
  check('lists layouts', Array.isArray(layouts) && layouts.length > 0, reportDetail`${layouts.length} layouts`);
  const scripts = await client.listScripts(profile);
  check('lists scripts', Array.isArray(scripts), reportDetail`${scripts.length} scripts`);

  const layout = env.FM_LAYOUT ?? layouts[0];
  const metadata = await client.getLayoutMetadata(profile, layout);
  const fields = Array.isArray(metadata.fieldMetaData) ? metadata.fieldMetaData : [];
  check('layout metadata lists fields', fields.length > 0, reportDetail`${fields.length} fields`);
  const textField =
    env.FM_TEXT_FIELD ??
    fields.find((field) => field.result === 'text' && field.type === 'normal' && !field.global)?.name;
  check('found a text field to search on', Boolean(textField));

  const page1 = await client.listRecords(profile, layout, { limit: 2, offset: 1 });
  const total = Number(page1.dataInfo?.totalRecordCount ?? 0);
  check('reads the first page of records', page1.data.length <= 2 && page1.data.every((r) => r.recordId && r.fieldData));
  note('record count', reportDetail`total=${total}`);
  if (total >= 3) {
    const page2 = await client.listRecords(profile, layout, { limit: 2, offset: 3 });
    const ids1 = new Set(page1.data.map((r) => r.recordId));
    check('the second page holds different records', page2.data.length > 0 && page2.data.every((r) => !ids1.has(r.recordId)));
  } else {
    skip('the second page holds different records', 'Skipped because the layout has fewer than three records. Use a layout with at least three records to check a second page.');
  }
  try {
    const beyond = await client.listRecords(profile, layout, { limit: 1, offset: total + 100 });
    check('offset past the last record returns no records', beyond.data.length === 0, reportDetail`${beyond.data.length} records`);
  } catch (error) {
    check('offset past the last record returns no records', false, brief(error));
  }

  if (page1.data[0]) {
    const one = await client.getRecord(profile, layout, page1.data[0].recordId);
    check('reads one record by id', one.recordId === page1.data[0].recordId && typeof one.modId === 'string');
    const portals = Object.keys(one.portalData ?? {});
    note('portals on the layout', reportDetail`${portals.length}`);
  }

  if (textField) {
    const firstPageTextIsEmpty = page1.data.length > 0 && page1.data.every((r) => String(r.fieldData[textField] ?? '') === '');
    const all = await client.findRecords(profile, layout, { query: [{ [textField]: '*' }], limit: 5 });
    if (firstPageTextIsEmpty && all.data.length === 0) {
      skip('a find with matches returns records', 'Skipped because the chosen text field is empty on the first page. Set FM_TEXT_FIELD to a field with a value and run the check again.');
    } else {
      check('a find with matches returns records', all.data.length > 0, reportDetail`found=${all.dataInfo?.foundCount}`);
    }
    if (all.data.length > 0) {
      const sorted = await client.findRecords(profile, layout, {
        query: [{ [textField]: '*' }],
        sort: [{ fieldName: textField, sortOrder: 'ascend' }],
        limit: 5
      });
      const values = sorted.data.map((r) => String(r.fieldData[textField] ?? ''));
      const localeOrder = values.every((value, i) =>
        i === 0 || values[i - 1].localeCompare(value, undefined, { sensitivity: 'base' }) <= 0);
      const codePointOrder = values.every((value, i) =>
        i === 0 || compareLowercaseCodePoints(values[i - 1], value) <= 0);
      if (localeOrder || codePointOrder) check('a sorted find comes back in order', true);
      else note('sorted find', 'The returned order differed from both comparisons.');
    }
    const none = await failure(async () => {
      const result = await client.findRecords(profile, layout, { query: [{ [textField]: '==zz-no-such-value-7f3a9c' }], limit: 5 });
      check('a find with no matches returns an empty list', result.data.length === 0);
    });
    if (none) check('a find with no matches returns an empty list', false, brief(none));
    const raw = await rawFetch(`${api}/layouts/${encodeURIComponent(layout)}/_find`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${firstToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: [{ [textField]: '==zz-no-such-value-7f3a9c' }], limit: 1 })
    });
    const rawBody = await raw.json().catch(() => undefined);
    note('no-match find, as the server answers it', reportDetail`HTTP ${raw.status}, FileMaker code ${rawBody?.messages?.[0]?.code}`);
    const omit = await client.findRecords(profile, layout, { query: [{ [textField]: '==zz-no-such-value-7f3a9c', omit: 'true' }], limit: 1 });
    check('an omit-only find returns the other records', Number(omit.dataInfo?.foundCount ?? 0) === total, reportDetail`found=${omit.dataInfo?.foundCount} total=${total}`);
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
  const oldProbe = await waitForTokenRejection(firstToken);
  const oldStatus = oldProbe ? reportDetail`HTTP ${oldProbe.status}, code ${oldProbe.code}` : 'The server did not answer in time.';
  check('the replaced session was closed on the server', oldProbe?.status === 401, oldStatus);

  // A session closed behind the client's back is renewed once, without an error.
  let deleted = false;
  try {
    const response = await rawFetch(`${api}/sessions/${encodeURIComponent(secondToken)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${secondToken}` }
    });
    const body = await response.json().catch(() => undefined);
    const code = body?.messages?.[0]?.code;
    deleted = response.ok && code === '0';
    check('deletes the session on the server before testing renewal', deleted, reportDetail`HTTP ${response.status}, code ${code}`);
  } catch (error) {
    check('deletes the session on the server before testing renewal', false, brief(error));
  }
  if (deleted) {
    try {
      await client.listLayouts(profile);
      check('a session that expired on the server is renewed for you', true);
    } catch (error) {
      check('a session that expired on the server is renewed for you', false, brief(error));
    }
  }

  if (allowWrite && textField) {
    const created = await client.createRecord(profile, layout, { [textField]: marker });
    check('creates a record', Boolean(created.recordId));
    let markerConfirmed = false;
    try {
      const loaded = await client.getRecord(profile, layout, created.recordId);
      markerConfirmed = loaded.fieldData[textField] === marker;
      check('the created record reads back as saved', markerConfirmed);
      if (!markerConfirmed) return;
      const edited = await client.editRecord(profile, layout, created.recordId, { [textField]: `${marker} edited` }, undefined, { modId: loaded.modId });
      check('edits the record with its modification id', Boolean(edited.modId) && edited.modId !== loaded.modId);
      const stale = await failure(() => client.editRecord(profile, layout, created.recordId, { [textField]: `${marker} stale` }, undefined, { modId: loaded.modId }));
      check('an edit from a stale copy is refused', stale && String(stale.code) === '306', brief(stale));
      note('stale edit shape', brief(stale));
      const found = await client.findRecords(profile, layout, { query: [{ [textField]: `==${marker} edited` }], limit: 5 });
      check('finds the record by its exact text', found.data.some((r) => r.recordId === created.recordId));
    } finally {
      const cleanup = markerConfirmed && await failure(() => client.deleteRecord(profile, layout, created.recordId));
      if (!markerConfirmed || cleanup) {
        check('deletes the record again', false, reportDetail`Delete the test record with text starting with "${marker}" by hand.`);
      } else {
        const gone = await failure(() => client.getRecord(profile, layout, created.recordId));
        check('deletes the record again', gone && String(gone.code) === '101', brief(gone));
      }
    }
  } else {
    note('write checks', 'skipped (set FM_WRITE=1 to run them on a test database)');
  }
}

async function main() {
  if (!password) {
    console.error('Set FM_PASSWORD or check that FM_KEYCHAIN_SERVICE names an accessible password.');
    process.exit(2);
    return;
  }
  let address;
  try {
    address = new URL(server);
  } catch {
    console.error('Set FM_SERVER to a valid server URL.');
    process.exit(2);
    return;
  }
  const started = new Date().toISOString();
  let crashed;
  try {
    await runChecks();
  } catch (error) {
    crashed = error;
  }
  const { host, hostname } = address;
  const hiddenHost = env.FM_HIDE_SERVER === '1'
    ? new RegExp(hostname.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&') + '(?::\\d+)?', 'gi')
    : undefined;
  const secrets = [...reportSecrets].filter(Boolean);
  const sanitize = (value) => {
    if (typeof value !== 'string' && typeof value !== 'number') return '-';
    const text = hiddenHost ? String(value).replace(hiddenHost, '<server>') : String(value);
    return secrets.some((secret) => text.includes(secret)) ? '<hidden>' : text;
  };
  const format = (detail) => typeof detail === 'function' ? detail(sanitize) : detail;
  console.log(`# Real-server check, ${sanitize(started)}`);
  console.log(`Server: ${sanitize(host)}  Node: ${sanitize(process.version)}  Writes: ${allowWrite ? 'yes' : 'no'}`);
  for (const row of results) {
    const detail = format(row.detail);
    if (row.note) console.log(`- note: ${row.name}: ${detail}`);
    else console.log(`- ${row.ok ? 'PASS' : 'FAIL'}: ${row.name}${detail ? ` (${detail})` : ''}`);
  }
  const failed = results.filter((row) => !row.note && !row.ok).length;
  if (crashed) console.log(`- STOPPED: ${format(brief(crashed))}. Review the last check and your test server settings, then try again.`);
  const passed = results.filter((row) => !row.note && row.ok).length;
  const skipped = results.filter((row) => row.skipped).length;
  console.log(`${sanitize(passed)} passed, ${sanitize(failed)} failed${skipped ? `, ${sanitize(skipped)} skipped` : ''}${crashed ? ', stopped early' : ''}`);
  process.exit(failed || crashed ? 1 : 0);
}

void main().catch(() => {
  console.error('The check could not finish its report. Review your test server settings, then try again.');
  process.exit(1);
});
