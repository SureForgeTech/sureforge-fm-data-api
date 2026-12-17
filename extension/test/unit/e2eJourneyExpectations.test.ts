import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { intakeStarters } from '@fmweb/shared';
import { FMClientError } from '../../src/services/errors';
import { SCRIPTS_PATH } from '../../src/services/fmClient/metadata';
import { extractFieldsFromMetadata } from '../../src/services/schemaService';
import { writableAppFields } from '../../src/services/fmWebAppModel';
// @ts-expect-error The mock server is JavaScript; it is loaded here as the server the journeys run against.
import { createEngine } from '../../test/mock-server/lib/engine.mjs';
import {
  EXPLORER_FAILURE_LABELS,
  explorerFailureText,
  fieldRowDescription
} from '../../src/views/fmExplorer';
// @ts-expect-error The UI harness is JavaScript; no browser dependencies are loaded here.
import * as journeyFacts from '../../e2e-ui/lib/journeyFacts.mjs';
import {
  captureSchemaSnapshot,
  confirmBatchUpdate,
  waitBatchCompletion
  // @ts-expect-error These journey flows run against a stubbed session here, without launching VS Code.
} from '../../e2e-ui/lib/flows.mjs';

const {
  BENCHMARK_FIELDS,
  BENCHMARK_FIELDS_SOURCE,
  BENCHMARK_STARTER,
  BENCHMARK_SUBMISSION,
  DEPLOY_FILES,
  DEPLOY_FOLDER,
  EXPLORER_FAILURE_LABEL,
  EXPLORER_FAILURE_REASON,
  explorerFailureReason,
  isFieldRow,
  isScriptRunRequest,
  PALETTE_EVERYDAY_COMMAND,
  PALETTE_POWER_USER_COMMAND,
  POWER_USER_SETTING,
  PUBLISH_ACTION,
  PUBLISH_URL_PATH,
  REAL_SAVES_ACTION,
  REAL_SAVES_LABEL,
  SCRIPT_LIST_REQUEST,
  STAFF_CREDENTIAL_FILE
} = journeyFacts;
const { WALKTHROUGH_STEPS } = journeyFacts;

const EXTENSION = path.join(__dirname, '../..');
const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION, 'package.json'), 'utf8'));

/**
 * The desktop suite needs a packaged extension and a display, so it cannot run in a pull request.
 * These cases hold the journeys' expectations against the code, so a product change that moves
 * one of them fails here rather than on the machine that runs the suite.
 */
/**
 * The fields the mock's Customers layout carries, as the server reports them. The journeys run
 * against that mock, so the field types they meet are the ones this returns.
 */
async function mockLayoutFields(): Promise<
  Array<{ name: string; result?: string; type?: string; global?: boolean; repetitions?: number }>
> {
  const engine = createEngine();
  const request = async (method: string, pathname: string, body: string, authorization: string) =>
    engine.dispatch({
      method,
      pathname,
      query: new URLSearchParams(),
      headers: { host: 'localhost', 'content-type': 'application/json', authorization },
      body: Buffer.from(body)
    });
  const session = await request(
    'POST',
    '/fmi/data/vLatest/databases/Quality/sessions',
    '{}',
    'Basic ' + Buffer.from('tester:testpass1').toString('base64')
  );
  assert(session.status === 200, `the mock refused the sign-in: ${session.status}`);
  const token = (session.json as { response?: { token?: string } }).response?.token;
  assert(token, 'the mock issued no session token');
  const metadata = await request(
    'GET',
    '/fmi/data/vLatest/databases/Quality/layouts/Customers',
    '',
    'Bearer ' + token
  );
  assert(metadata.status === 200, `the mock refused the layout metadata: ${metadata.status}`);
  const fields = (metadata.json as { response?: { fieldMetaData?: unknown } }).response
    ?.fieldMetaData;
  assert(Array.isArray(fields) && fields.length > 0, 'the mock returned no field metadata');
  // The fields the Explorer renders come from the product's own extraction of what the mock
  // returns, so the row held here is the row the Explorer writes.
  const extracted = extractFieldsFromMetadata(
    (metadata.json as { response?: Record<string, unknown> }).response ?? {}
  );
  assert(extracted.length === fields.length, 'the product extracted a different number of fields');
  return extracted;
}

describe('the desktop journeys expect what the product does', () => {
  it('names every walkthrough step visible in a fresh workspace', () => {
    const declared = (manifest.contributes.walkthroughs ?? []).flatMap(
      (walkthrough: { steps?: { title: string; when?: string }[] }) =>
        (walkthrough.steps ?? []).filter((step) => !step.when).map((step) => step.title)
    );
    expect(declared.length).toBeGreaterThan(0);
    expect(WALKTHROUGH_STEPS).toEqual(declared);
  });

  it('counts a field row the way the Explorer writes it', async () => {
    // The Explorer writes the type, the kind when it is not the type's own name, and the
    // repetition count. The fields are the ones the mock's own layout carries, so a field type the
    // mock adds fails here rather than quietly dropping rows from the journey's count.
    const rows = await mockLayoutFields();
    expect(rows.length).toBeGreaterThan(0);
    for (const field of rows) {
      const description = fieldRowDescription(field);
      expect(description).toBeTruthy();
      expect(isFieldRow(`${field.name} ${description}`), `${field.name}: ${description}`).toBe(
        true
      );
    }
    // A field with nothing to say has no description at all.
    expect(fieldRowDescription({ name: 'Empty' })).toBeUndefined();
    // A row that names no field type is not a field row.
    expect(isFieldRow('Customers Database')).toBe(false);
    expect(isFieldRow('Status Value list')).toBe(false);
  });

  it('names the Explorer failure row the Explorer names', () => {
    // The journeys look for the row by this label, so it has to be the one the tree writes.
    expect(EXPLORER_FAILURE_LABEL).toBe(EXPLORER_FAILURE_LABELS.layouts);
    expect(EXPLORER_FAILURE_LABELS.fields).not.toBe(EXPLORER_FAILURE_LABELS.layouts);
    expect(EXPLORER_FAILURE_LABELS.valueLists).not.toBe(EXPLORER_FAILURE_LABELS.layouts);
  });

  it('reads the reason an Explorer failure row carries, with the cause in its tooltip', () => {
    // The failure the journeys drive: the server answers a data call with a web page.
    const error = new FMClientError(
      'The server did not return Data API JSON (layouts; HTTP 200, text/html). ' +
        'A web page, proxy, firewall or sign-in page may be answering instead of FileMaker Server.',
      { status: 200, code: 'NOT_DATA_API_RESPONSE', kind: 'server' }
    );
    const failure = explorerFailureText(error, 'Use FileMaker: Connect, then refresh explorer.');
    // The row names what went wrong; it is never the generic advice on its own.
    expect(failure.description.length).toBeGreaterThan(0);
    expect(failure.description).not.toMatch(/use filemaker: connect, then refresh explorer/i);
    // The full cause is in the tooltip.
    expect(failure.tooltip).toMatch(/web page/i);
    expect(failure.tooltip).toMatch(/output channel/i);

    // The reason has to name the failure, or the journey's fallback could not tell a failure
    // from the generic advice.
    expect(failure.description).toMatch(EXPLORER_FAILURE_REASON);
    // A failure with no status to quote still has to name what went wrong.
    const offline = explorerFailureText(
      new FMClientError('connect ECONNREFUSED 127.0.0.1:443', { kind: 'network' }),
      'Use FileMaker: Connect, then refresh explorer.'
    );
    expect(offline.description).toMatch(EXPLORER_FAILURE_REASON);

    const row = `${EXPLORER_FAILURE_LABEL} ${failure.description}`;
    expect(explorerFailureReason(row)).toBe(failure.description);
  });

  it('leaves the script list request out of what a script run sent', () => {
    // The panel asks the server for the script list when it opens, and the client signs in
    // before the run.
    expect(isScriptRunRequest('GET /databases/Quality/scripts -> 200/0')).toBe(false);
    expect(isScriptRunRequest('POST /databases/Quality/sessions -> 200/0')).toBe(false);
    expect(
      isScriptRunRequest('GET /layouts/Customers/script/Echo?script.param=only -> 200/0')
    ).toBe(true);
    // A record read and a find are what the check exists to catch, so they have to survive it.
    expect(isScriptRunRequest('GET /layouts/Customers/records/1 -> 200/0')).toBe(true);
    expect(isScriptRunRequest('POST /layouts/Customers/_find -> 200/0')).toBe(true);
  });

  it('recognises the script list request the product sends', () => {
    // The journey leaves the script list out of the requests a script run made. The path comes
    // from the product, so a rename here breaks this case rather than the journey.
    expect(SCRIPT_LIST_REQUEST.test(SCRIPTS_PATH)).toBe(true);
    expect(SCRIPT_LIST_REQUEST.test('/sessions')).toBe(false);
    expect(isScriptRunRequest('GET /sessions')).toBe(false);
    expect(isScriptRunRequest(`GET ${SCRIPTS_PATH}`)).toBe(false);
  });
});

describe('desktop journey confirmations', () => {
  function sessionWithToasts(...toasts: string[]) {
    return {
      dismissToasts: vi.fn(async () => {}),
      cmd: vi.fn(async () => {}),
      pickerOpen: vi.fn(async () => false),
      page: { waitForTimeout: vi.fn(async () => {}) },
      waitToast: vi.fn(async (pattern: RegExp) => {
        const notice = toasts.find((toast) => pattern.test(toast));
        if (!notice) throw new Error(`No notification matching ${pattern}`);
        return notice;
      })
    };
  }

  it.each([
    [
      'Batch export started.',
      /Batch export finished: 200 records\./,
      'Batch export finished: 200 records.'
    ],
    [
      'Batch update started.',
      /Batch update dry run finished: 4 rows checked, 0 with errors\./,
      'Batch update dry run finished: 4 rows checked, 0 with errors.'
    ],
    [
      'Batch update started.',
      /Batch update finished: 3 updated, 1 failed\./,
      'Batch update finished: 3 updated, 1 failed.'
    ]
  ])(
    'waits past "%s" for the completion notice and requires Show Jobs',
    async (started, expected, finished) => {
      const success = `Show Jobs ${finished}`;
      const session = sessionWithToasts(`Started job 12345678.`, `Show Jobs ${started}`, success);
      await expect(waitBatchCompletion(session, expected)).resolves.toBe(success);
      await expect(waitBatchCompletion(sessionWithToasts(finished), expected)).rejects.toThrow(
        'did not offer Show Jobs'
      );
    }
  );

  it('reports a failed export as a job failure instead of accepting a start notice', async () => {
    const session = sessionWithToasts(
      'Show Jobs Batch export started.',
      'Show Jobs Batch export failed: Cannot write the file.'
    );
    await expect(
      waitBatchCompletion(session, /Batch export finished: 200 records\./)
    ).rejects.toThrow('Cannot write the file');
  });

  it.each([1, 3, 4])('confirms a batch update using its %i-row button', async (rows) => {
    const session = {
      waitModal: vi.fn(
        async () => `Update ${rows} ${rows === 1 ? 'record' : 'records'} on Products?`
      ),
      modal: vi.fn(async () => {})
    };
    await confirmBatchUpdate(session, rows);
    expect(session.modal).toHaveBeenCalledWith(
      `Update ${rows} ${rows === 1 ? 'record' : 'records'}`
    );
    await expect(confirmBatchUpdate(session, rows + 1)).rejects.toThrow(
      `Update ${rows} ${rows === 1 ? 'record' : 'records'} on`
    );
    expect(session.modal).toHaveBeenCalledTimes(1);
  });

  it('waits for the current snapshot notice with the exact layout name', async () => {
    const notice = 'Saved a schema snapshot of Products (QA) .';
    const session = sessionWithToasts(
      'Captured schema snapshot 12345678 for Products (QA) .',
      'Saved a schema snapshot of Products (QA).',
      notice
    );
    await expect(captureSchemaSnapshot(session, 'Products (QA) ')).resolves.toBe(notice);
    expect(session.cmd).toHaveBeenCalledWith('FileMaker: Capture Schema Snapshot');
    expect(session.dismissToasts).toHaveBeenCalledBefore(session.cmd);
  });
});

describe('the palette-toggle journey', () => {
  const commands = new Map<string, { command: string; title: string; category?: string }>(
    manifest.contributes.commands.map(
      (entry: { command: string; title: string; category?: string }) => [entry.command, entry]
    )
  );
  const palette = new Map<string, string>(
    manifest.contributes.menus.commandPalette.map((entry: { command: string; when?: string }) => [
      entry.command,
      entry.when ?? 'true'
    ])
  );
  /** The rows of the Command Palette are named "Category: Title". */
  const byLabel = new Map<string, string>(
    [...commands].map(([id, entry]) => [`${entry.category ?? ''}: ${entry.title}`, id])
  );

  it('checks two commands that are the palette rows', () => {
    // The journey types these two names into the palette. A rename in the manifest breaks this
    // case rather than the journey on the machine that runs the suite.
    expect(byLabel.has(PALETTE_EVERYDAY_COMMAND), PALETTE_EVERYDAY_COMMAND).toBe(true);
    expect(byLabel.has(PALETTE_POWER_USER_COMMAND), PALETTE_POWER_USER_COMMAND).toBe(true);
  });

  it('the everyday one is in the palette without the power-user setting', () => {
    // The everyday command carries no commandPalette entry at all: no when clause gates it, so
    // the default palette always offers it. A new gate - even a mild one such as
    // filemaker.hasProfiles - would hide it on the machine that runs the suite, so the case has
    // to fail here first.
    expect(palette.has(byLabel.get(PALETTE_EVERYDAY_COMMAND)!), PALETTE_EVERYDAY_COMMAND).toBe(
      false
    );
  });

  it('the power-user one waits behind the setting', () => {
    const when = palette.get(byLabel.get(PALETTE_POWER_USER_COMMAND)!);
    expect(when, PALETTE_POWER_USER_COMMAND).toBe('filemaker.powerUserMode');
  });

  it('the setting the journey toggles drives the context the manifest reads', () => {
    // The journey flips the power-user setting; the manifest hides commands on the
    // filemaker.powerUserMode context. The extension sets that context from the setting, and the
    // setting is off by default, which is what makes the everyday palette the default.
    const settingsSource = fs.readFileSync(
      path.join(EXTENSION, 'src/services/settingsService.ts'),
      'utf8'
    );
    const settingsKey = POWER_USER_SETTING.replace(/^filemaker\./, '');
    expect(settingsSource).toContain(`get<boolean>('${settingsKey}', false)`);
    const extensionSource = fs.readFileSync(path.join(EXTENSION, 'src/extension.ts'), 'utf8');
    expect(extensionSource).toContain(`'filemaker.powerUserMode'`);
    expect(extensionSource).toContain('isPowerUserModeEnabled()');
  });

  it('the journey reads its names from the shared facts', () => {
    // The journey and this file must not carry two copies of the names. The journey imports them
    // from journeyFacts.mjs, so a change moves both at once.
    const journey = fs.readFileSync(
      path.join(EXTENSION, 'e2e-ui/journeys/j18-palette-toggle.mjs'),
      'utf8'
    );
    expect(journey).toMatch(/from '\.\.\/lib\/journeyFacts\.mjs'/);
    for (const name of [
      'PALETTE_EVERYDAY_COMMAND',
      'PALETTE_POWER_USER_COMMAND',
      'POWER_USER_SETTING'
    ]) {
      expect(journey, name).toContain(name);
    }
  });
});

describe('the one-hour benchmark journey', () => {
  const createSource = fs.readFileSync(
    path.join(EXTENSION, 'src/commands/createFmWebApp.ts'),
    'utf8'
  );
  const projectSource = fs.readFileSync(
    path.join(EXTENSION, 'src/commands/fmWebProject.ts'),
    'utf8'
  );
  const previewSource = fs.readFileSync(
    path.join(EXTENSION, 'src/services/fmWebPreviewProcess.ts'),
    'utf8'
  );
  const publishingFlow = fs.readFileSync(path.join(EXTENSION, 'e2e-ui/lib/flows.mjs'), 'utf8');

  it('picks rows the product actually offers', () => {
    // The starter is a shared row; the other three are pickers and a button in the product's own
    // commands. A rename breaks this case rather than the journey on the machine that runs the
    // suite.
    expect(intakeStarters.map((starter) => starter.label)).toContain(BENCHMARK_STARTER);
    expect(createSource, BENCHMARK_FIELDS_SOURCE).toContain(`'${BENCHMARK_FIELDS_SOURCE}'`);
    expect(projectSource, PUBLISH_ACTION).toContain(`'${PUBLISH_ACTION}'`);
    expect(projectSource, REAL_SAVES_LABEL).toContain(`'${REAL_SAVES_LABEL}'`);
  });

  it('maps fields the hosted layout really carries, in the order the form lists them', async () => {
    const fields = await mockLayoutFields();
    // The product's own rule for "writable": the mapping step applies exactly this filter.
    const writable = writableAppFields(fields as never).map((field) => field.name);
    for (const name of BENCHMARK_FIELDS) {
      expect(writable, name).toContain(name);
    }
    // The form's input ids are positional, so the submission's keys are the mapped field order.
    // The derivation is the product's own; a change to it moves both the journey and this case.
    expect(Object.keys(BENCHMARK_SUBMISSION)).toEqual(
      BENCHMARK_FIELDS.map((_name: string, index: number) => `field-${index + 1}`)
    );
    const modelSource = fs.readFileSync(
      path.join(EXTENSION, 'src/services/fmWebAppModel.ts'),
      'utf8'
    );
    expect(modelSource).toContain('`field-${index + 1}`');
  });

  it('names the folder the journey copies and the commands it runs', () => {
    // The end-to-end journey copies the active bundle as a unit - the app reads its forms and
    // layouts from beside it - and runs the production commands the guide names. Each fact here
    // is held against the product, so a move of either side fails this case before the weekly
    // desktop run finds it.
    expect(journeyFacts.ACTIVE_BUNDLE_FOLDER).toBe('.fmweb/deploy/default');
    const releases = fs.readFileSync(path.join(EXTENSION, 'src/services/fmWebReleases.ts'), 'utf8');
    expect(releases).toContain("'.fmweb', 'deploy', environmentId(id)");
    expect(releases).toContain("destination?.id ?? 'default'");
    expect(releases).toContain("'runtime-next/'");
    // The decisive fact: the app reads its forms from its PARENT, so the folder travels whole.
    const registry = fs.readFileSync(
      path.join(EXTENSION, '../runtime-next/lib/intake-registry.ts'),
      'utf8'
    );
    expect(registry).toContain("'intakes'");
    expect(registry).toContain("resolve(process.cwd(), '..')");
    const appPackage = fs.readFileSync(
      path.join(EXTENSION, '../runtime-next/package.json'),
      'utf8'
    );
    expect(appPackage).toContain('"build": "tsc');
    expect(appPackage).toContain('next start');
    expect(journeyFacts.APP_BUILD_COMMAND).toEqual(['run', 'build']);
    expect(projectSource).toContain(
      'cd runtime-next\nnpm ci --ignore-scripts --include=optional\nnpm run build\nnpm start'
    );
    expect(projectSource).toContain('npm run build');
  });

  it('publishes the folder and the URL the journey reads', () => {
    expect(publishingFlow).toContain('PUBLISH_ACTION');
    expect(publishingFlow).toContain('PUBLISH_READY');
    expect(projectSource).toContain(journeyFacts.PUBLISH_READY);
    expect(DEPLOY_FOLDER.split('/')).toEqual(['.fmweb', 'deploy']);
    expect(projectSource).toContain("'.fmweb', 'deploy'");
    for (const file of DEPLOY_FILES) {
      expect(projectSource, file).toContain(`'${file}'`);
    }
    const starter = intakeStarters.find((item) => item.label === BENCHMARK_STARTER);
    expect(starter, BENCHMARK_STARTER).toBeTruthy();
    expect(PUBLISH_URL_PATH).toBe(`/intake/${starter!.id}`);
    expect(projectSource).toContain('intake/${id}');
    expect(projectSource).toContain('publicFormIds.map');
  });

  it('pre-maps exactly the fields the journey confirms', async () => {
    // The journey confirms the picker's pre-selection instead of clicking rows: a click on a
    // pre-picked row of a multi-select picker unticks it. The pre-selection is the product's own
    // rule over the layout's writable fields, so when it moves, the journey moves with it.
    const picked = /picked: draft \? suggested\.has\(field\.name\) : (\/[^\n]*\/[a-z]+)\.test/.exec(
      createSource
    );
    expect(picked, 'the pre-selection rule is in the product source').toBeTruthy();
    const literal = picked![1]!;
    const rule = new RegExp(
      literal.slice(1, literal.lastIndexOf('/')),
      literal.slice(literal.lastIndexOf('/') + 1)
    );
    const fields = await mockLayoutFields();
    const writable = writableAppFields(fields as never).map((field) => field.name);
    const prePicked = writable.filter((name) => rule.test(name.trim()));
    // The ORDER is the pin: the form's input ids are positional (field-1 is the first mapped
    // field), so a reordered layout silently rebinds every value the journey submits. Sorted
    // sets would pass while the live journey sent an email address into a name field.
    expect(prePicked).toEqual(BENCHMARK_FIELDS);
  });

  it('the real-saves button is the one the journey clicks', () => {
    // The other editor action previews sample data, where the confirmation offers "Run" and no
    // staff credential is written. The journey must click the action that saves real records.
    const panelSource = fs.readFileSync(
      path.join(EXTENSION, 'src/webviews/fmWebApp/index.ts'),
      'utf8'
    );
    expect(panelSource, REAL_SAVES_ACTION).toContain(`data-action="${REAL_SAVES_ACTION}"`);
    // The action's own line must carry the real-saves routing: the sibling action previews
    // sample data, and a fact that named it would pass a mere presence check.
    expect(createSource, REAL_SAVES_ACTION).toMatch(
      new RegExp(`action === '${REAL_SAVES_ACTION}'\\)[^\\n]*registrationMode: 'filemaker'`)
    );
  });

  it('the publish step runs on the mapping the editor action saved', () => {
    // The publish action loads the saved app, and the app file is written only when the editor's
    // action runs. The journey orders its steps around this coupling; a change to either side
    // fails here rather than in the middle of a desktop run.
    expect(projectSource).toContain('intakes.load(starter.id)');
    expect(createSource).toContain('intakes.createApp(');
  });

  it('reads the staff credential from the file the preview writes', () => {
    expect(previewSource, STAFF_CREDENTIAL_FILE).toContain(`'${STAFF_CREDENTIAL_FILE}'`);
  });

  it('the journey reads its names from the shared facts', () => {
    // The journey and this file must not carry two copies of the names. The journey imports them
    // from journeyFacts.mjs, so a change moves both at once.
    const journey = fs.readFileSync(
      path.join(EXTENSION, 'e2e-ui/journeys/j19-benchmark.mjs'),
      'utf8'
    );
    expect(journey).toMatch(/from '\.\.\/lib\/journeyFacts\.mjs'/);
    for (const name of [
      'BENCHMARK_FIELDS',
      'BENCHMARK_FIELDS_SOURCE',
      'BENCHMARK_STARTER',
      'BENCHMARK_SUBMISSION',
      'DEPLOY_FILES',
      'DEPLOY_FOLDER',
      'PUBLISH_URL_PATH',
      'REAL_SAVES_ACTION',
      'REAL_SAVES_LABEL',
      'STAFF_CREDENTIAL_FILE'
    ]) {
      expect(journey, name).toContain(name);
    }
  });
});
