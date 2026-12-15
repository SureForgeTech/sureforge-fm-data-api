import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import './e2e-journeys.test.mjs';
import './fmweb-template.test.mjs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
// A file anywhere in the repository, for checks that reach outside .github/.
const readRepo = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const ci = parse(read('workflows/ci.yml'));

// The root gate uses --if-present. Keep the accepted command shape narrow so
// an echo, ESLint information flag, or shell operator cannot silently pass it.
// Expand this guard when a workspace intentionally needs a different command.
const lintScriptProblem = (script) => {
  if (typeof script !== 'string' || script.trim() === '') return 'the lint script is empty';
  if (/[;&|\n`$<>]/.test(script)) return 'the lint script contains a shell operator';
  const tokens = script
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^["']|["']$/g, ''));
  if (tokens[0] === 'npx') tokens.shift();
  if (tokens.shift() !== 'eslint') return 'the lint script never runs eslint';
  const targets = tokens.filter((token) => token !== '--max-warnings=0');
  if (!targets.some((token) => !token.startsWith('-'))) return 'the eslint run lints no files';
  if (!tokens.includes('--max-warnings=0')) return 'the eslint run does not pass --max-warnings=0';
  if (targets.some((token) => token.startsWith('-') || !/^[\w./*{}?,!-]+$/.test(token))) {
    return 'the eslint run has unsupported arguments';
  }
  return null;
};

// The lint gate of one workspace, checked against a manifest-like object.
const assertRealLintScript = (label, manifest) => {
  const script = manifest?.scripts?.lint;
  assert.ok(
    typeof script === 'string' && script.trim() !== '',
    `${label} needs a lint script for the root lint gate`
  );
  const problem = lintScriptProblem(script);
  assert.equal(
    problem,
    null,
    `${label} needs a lint script that runs eslint over files with --max-warnings=0: ${problem}`
  );
};

test('both CI test jobs run workspace tests after shared is built', () => {
  for (const name of ['build-test', 'cross-platform']) {
    const steps = ci.jobs[name].steps;
    const build = steps.findIndex((step) => step.name === 'Build');
    assert.ok(build >= 0);
    assert.ok(
      steps.findIndex((step) => step.run === 'npm test -w designer-ui -w runtime-next') > build
    );
  }
});

test('the required build-test context gates Windows and Ubuntu checks', () => {
  assert.equal(ci.jobs['build-test'].needs, 'cross-platform');
  assert.equal(ci.jobs['build-test'].if, 'always()');
  assert.deepEqual(ci.jobs['cross-platform'].strategy.matrix.os, [
    'windows-latest',
    'ubuntu-latest'
  ]);
  const guard = ci.jobs['build-test'].steps[0];
  assert.equal(guard.env.PLATFORM_RESULT, '${{ needs.cross-platform.result }}');
  for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
    const child = spawnSync('bash', ['-c', guard.run], {
      env: { PATH: process.env.PATH ?? '', PLATFORM_RESULT: result }
    });
    assert.equal(child.status, result === 'success' ? 0 : 1, result);
  }
});

test('the required build-test job enforces formatting after installing dependencies', () => {
  const steps = ci.jobs['build-test'].steps;
  const install = steps.findIndex((step) => step.run === 'npm ci');
  const formatting = steps.findIndex((step) => step.run === 'npm run format:check');
  assert.ok(install >= 0 && formatting > install);
  assert.equal(steps[formatting].if, undefined);
  assert.equal(steps[formatting]['continue-on-error'], undefined);
});

test('the local checklist in the CI guide runs every npm script the required job runs', () => {
  // The fenced block that follows the sentence introducing the local checklist.
  const [, afterAnchor] = readRepo('docs/CI.md').split('To run the checks locally');
  assert.ok(
    afterAnchor,
    'docs/CI.md must introduce the local checklist with "To run the checks locally"'
  );
  const lines = (afterAnchor.split('```')[1] ?? '').split('\n').map((line) => line.trim());
  // One command per line, so a step written as a multi-line script with a preamble is covered too.
  const scripts = ci.jobs['build-test'].steps.flatMap((step) =>
    (typeof step.run === 'string' ? step.run : '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^npm (run|test) /.test(line))
  );
  assert.ok(scripts.length > 0, 'the required job runs no npm script');
  for (const script of scripts) {
    assert.ok(lines.includes(script), `docs/CI.md must tell contributors to run \`${script}\``);
  }
});

test('strict E2E fails instead of skipping when its VSIX prerequisite is absent', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'fm-e2e-prerequisite-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  for (const strict of ['0', '1']) {
    const child = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../../extension/e2e-ui/run.mjs', import.meta.url))],
      {
        encoding: 'utf8',
        timeout: 10000,
        env: {
          PATH: process.env.PATH ?? '',
          DISPLAY: ':99',
          E2E_VSIX: join(temp, 'missing.vsix'),
          E2E_STRICT: strict
        }
      }
    );
    assert.equal(child.error, undefined);
    assert.match(child.stdout, /no VSIX/);
    assert.equal(child.status, strict === '1' ? 1 : 0, child.stderr);
  }
});

// When the full real-desktop suite runs: weekly, on demand, for release tags, and on a pull
// request that changes the journeys or their harness (or whose change check itself failed).
const E2E_FULL_IF =
  "!cancelled() && (github.event_name == 'schedule' || startsWith(github.ref, 'refs/tags/v') || " +
  "github.event_name == 'workflow_dispatch' || (github.event_name == 'pull_request' && " +
  "(needs.e2e-ui-changes.outputs.journeys == 'true' || needs.e2e-ui-changes.result == 'failure')))";

test('strict real VS Code E2E runs weekly, on demand, before release packaging and on journey PRs', () => {
  assert.deepEqual(ci.on.schedule, [{ cron: '0 8 * * 1' }]);
  const job = ci.jobs['e2e-ui'];
  assert.ok(Object.hasOwn(ci.on, 'workflow_dispatch'));
  assert.equal(job.if, E2E_FULL_IF);
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.equal(job['timeout-minutes'], 120);
  assert.deepEqual(job.permissions, { contents: 'read' });
  const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with['persist-credentials'], false);
  const run = job.steps.find((step) => step.name === 'Run strict real VS Code UI journeys');
  assert.ok(run);
  assert.equal(run.env.E2E_STRICT, '1');
  assert.equal(run.run, 'xvfb-run -a npm run test:e2e-ui -w extension');
  assert.ok(job.steps.some((step) => step.name === 'Package the Marketplace VSIX'));
  const upload = job.steps.find((step) => step.name === 'Upload E2E report and logs');
  assert.equal(upload.if, 'always()');
  assert.equal(upload.with.path, 'artifacts/e2e-ui/');
  assert.deepEqual(ci.jobs.package.needs, ['build-test', 'e2e-ui']);
});

test('the first-run smoke journey repeats in CI on Linux, against the mock only', () => {
  const job = ci.jobs['e2e-ui-smoke'];
  assert.ok(job, 'the first-run smoke job is missing');
  // Linux only: the runner needs a display, and the job says so by using xvfb-run.
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.deepEqual(job.permissions, { contents: 'read' });
  const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with['persist-credentials'], false);
  // The VSIX is the runner's prerequisite, so it has to be packaged in the same job.
  assert.ok(job.steps.some((step) => step.name === 'Package the Marketplace VSIX'));
  const run = job.steps.find((step) => step.name === 'Run the first-run smoke journey');
  assert.ok(run, 'the smoke journey is never run');
  assert.match(run.run, /^xvfb-run -a npm run test:e2e-ui -w extension$/);
  assert.equal(run.env.E2E_STRICT, '1', 'a skipped prerequisite must fail the job, not pass it');
  assert.ok(run.env.E2E_ONLY, 'the job must name the one journey it runs');
  const upload = job.steps.find((step) => step.name === 'Upload E2E report and logs');
  assert.equal(upload.if, 'always()');
  assert.equal(upload.with.path, 'artifacts/e2e-ui/');

  // E2E_ONLY selects journeys by file-name prefix, so the name in the workflow has to
  // match exactly one journey file that exists in the repository.
  const only = run.env.E2E_ONLY;
  const journeys = readdirSync(new URL('../../extension/e2e-ui/journeys/', import.meta.url))
    .filter((file) => /^j\d+.*\.mjs$/.test(file))
    .sort();
  const selected = journeys.filter((file) => file.startsWith(only));
  assert.equal(selected.length, 1, `E2E_ONLY=${only} matches ${JSON.stringify(selected)}`);
  // The journey has to keep covering the mock calls the documentation used to deny.
  const journey = readRepo(`extension/e2e-ui/journeys/${selected[0]}`);
  assert.match(journey, /productInfo/, 'the smoke journey must check the product info call');
  assert.match(journey, /databases/, 'the smoke journey must check the database list call');
});

test('the weekly full real-desktop suite still gates the release package', () => {
  // The short smoke job does not replace the weekly suite: the tag pipeline still waits
  // for every journey, and the smoke job is not a second release gate.
  const job = ci.jobs['e2e-ui'];
  assert.ok(Object.hasOwn(ci.on, 'workflow_dispatch'));
  assert.equal(job.if, E2E_FULL_IF);
  assert.ok(!ci.jobs.package.needs.includes('e2e-ui-smoke'));
});

// Every job the release package waits for, directly or through another job, must be able to
// run on a tag: one event-only if anywhere above package skips the whole release silently.
test('no job above the release package is limited to other events', () => {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const needs = ci.jobs[name].needs ?? [];
    for (const parent of Array.isArray(needs) ? needs : [needs]) {
      const cond = ci.jobs[parent].if ?? '';
      assert.doesNotMatch(
        cond,
        /^github\.event_name == '(pull_request|schedule|workflow_dispatch|push)'$/,
        `${parent} is limited to one event, which skips package on a tag`
      );
      visit(parent);
    }
  };
  visit('package');
  assert.ok(seen.has('e2e-ui-changes'), 'package should wait for the journey-change check');
});

test('a pull request that changes the journeys runs the full real-desktop suite', () => {
  const changes = ci.jobs['e2e-ui-changes'];
  assert.ok(changes, 'the journey-change check is missing');
  // No job-level if: a skipped job here would carry down through e2e-ui and silently skip
  // the tag package, publish and release jobs (GitHub skips a job when any job above it
  // in the chain was skipped). Outside pull requests the step only writes journeys=false.
  assert.equal(changes.if, undefined);
  assert.equal(changes['runs-on'], 'ubuntu-latest');
  assert.deepEqual(changes.permissions, { contents: 'read' });
  assert.equal(changes.outputs.journeys, '${{ steps.diff.outputs.journeys }}');
  const checkout = changes.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.if, "github.event_name == 'pull_request'");
  assert.equal(checkout.with['persist-credentials'], false);
  // The base commit must be in the clone for the diff to see the pull request's changes.
  assert.equal(checkout.with['fetch-depth'], 0);
  const diff = changes.steps.find((step) => step.id === 'diff');
  assert.equal(diff.env.BASE_SHA, '${{ github.event.pull_request.base.sha }}');
  assert.equal(diff.env.HEAD_SHA, '${{ github.event.pull_request.head.sha }}');
  // Untrusted pull request values reach the script only through the environment.
  assert.doesNotMatch(diff.run, /\$\{\{/);
  assert.match(diff.run, /set -euo pipefail/);
  assert.match(diff.run, /"\$GITHUB_EVENT_NAME" != 'pull_request'/);
  assert.match(
    diff.run,
    /git diff --name-only "\$BASE_SHA\.\.\.\$HEAD_SHA" -- extension\/e2e-ui\//
  );
  assert.match(diff.run, /journeys=true/);
  assert.match(diff.run, /journeys=false/);

  const full = ci.jobs['e2e-ui'];
  assert.equal(full.needs, 'e2e-ui-changes');
  assert.equal(full.if, E2E_FULL_IF);
});

test('the root lint and coverage gates reach every workspace', () => {
  const root = JSON.parse(read('../package.json'));
  assert.equal(root.scripts.lint, 'npm run lint --workspaces --if-present');
  assert.equal(root.scripts['test:coverage'], 'npm run test:coverage --workspaces --if-present');

  // --workspaces --if-present only runs a script a workspace actually has, so a
  // workspace without these scripts is silently left out of the root gates. Every
  // workspace of the root manifest is therefore checked here, and the check reads
  // what the scripts do: a script that only pretends to lint ("echo eslint
  // skipped", "eslint --version") would pass a keyword check and leave the
  // workspace unchecked.
  assert.ok(
    Array.isArray(root.workspaces) && root.workspaces.length > 0,
    'the root manifest must list its workspaces'
  );
  for (const workspace of root.workspaces) {
    const manifest = JSON.parse(read(`../${workspace}/package.json`));
    const scripts = manifest.scripts ?? {};
    assert.ok(scripts.lint, `${workspace} needs a lint script for the root lint gate`);
    assertRealLintScript(workspace, manifest);
    if (scripts.test) {
      assert.ok(
        scripts['test:coverage'],
        `${workspace} needs a test:coverage script for the root coverage gate`
      );
      assert.match(
        scripts['test:coverage'],
        /coverage/,
        `${workspace} needs a test:coverage script that measures coverage, not a script that only says so`
      );
    } else {
      assert.ok(
        !scripts['test:coverage'],
        `${workspace} has no test script, so a test:coverage script would report coverage of nothing`
      );
    }
  }

  for (const job of ['build-test', 'cross-platform']) {
    const steps = ci.jobs[job].steps;
    assert.ok(
      steps.some((step) => step.run === 'npm run lint'),
      `${job} must run the root lint gate`
    );
    assert.ok(
      steps.some((step) => step.run === 'npm run test:coverage'),
      `${job} must run the root coverage gate`
    );
  }
});

test('the lint guard accepts a manifest lint script that really runs eslint over files', () => {
  for (const lint of [
    'eslint "src/**/*.ts" --max-warnings=0',
    'eslint src --max-warnings=0',
    'eslint . --max-warnings=0',
    'npx eslint "src/**/*.ts" --max-warnings=0'
  ]) {
    const manifest = { scripts: { lint } };
    assert.equal(lintScriptProblem(lint), null, `${lint} must pass the lint guard`);
    assert.doesNotThrow(() => assertRealLintScript('example', manifest));
  }
});

test('the lint guard rejects a lint script that only pretends to lint', () => {
  const cases = [
    ['echo eslint skipped', /never runs eslint/],
    ['eslint --version', /lints no files/],
    ['eslint --version src --max-warnings=0', /unsupported arguments/],
    ['eslint --print-config src --max-warnings=0', /unsupported arguments/],
    ['eslint src --max-warnings=0 || true', /shell operator/],
    ['eslint src --max-warnings=0 | tee log', /shell operator/]
  ];
  for (const [lint, reason] of cases) {
    const manifest = { scripts: { lint } };
    assert.match(lintScriptProblem(lint), reason, `${lint} must fail the lint guard`);
    assert.throws(() => assertRealLintScript('example', manifest), /lint script/);
  }
});

test('the lint guard rejects a lint run without files, without --max-warnings=0, or without a lint script', () => {
  for (const [lint, reason] of [
    ['eslint --max-warnings=0', /lints no files/],
    ['eslint "src/**/*.ts"', /does not pass --max-warnings=0/],
    ['eslint "src/**/*.ts" --max-warnings=1', /does not pass --max-warnings=0/],
    ['true', /never runs eslint/]
  ]) {
    assert.match(lintScriptProblem(lint), reason, `${lint} must fail the lint guard`);
  }

  assert.match(lintScriptProblem(undefined), /empty/);
  assert.throws(() => assertRealLintScript('example', { scripts: {} }), /needs a lint script/);
});

test('only PR runs cancel predecessors; branch pushes do not duplicate PR runs', () => {
  assert.deepEqual(ci.on.push.branches, ['main']);
  assert.deepEqual(ci.on.push.tags, ['v*']);
  assert.ok('pull_request' in ci.on);
  assert.equal(ci.concurrency['cancel-in-progress'], "${{ github.event_name == 'pull_request' }}");
  assert.equal(
    ci.concurrency.group,
    '${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}'
  );
});

test('CI checks the mock contract and enforces a 3 MiB VSIX budget', () => {
  const steps = ci.jobs['build-test'].steps;
  assert.ok(steps.some((step) => step.run === 'npm run mock:check -w extension'));
  assert.equal(
    steps.find((step) => step.name === 'Enforce VSIX size budget').env.VSIX_BUDGET_BYTES,
    '3145728'
  );
});

test('required CI uses hosted runners without depending on repository runner variables', () => {
  assert.equal(ci.jobs['build-test']['runs-on'], 'ubuntu-latest');
  assert.equal(ci.jobs['cross-platform'].name, 'cross-platform (${{ matrix.os }})');
  assert.equal(ci.jobs['cross-platform']['runs-on'], '${{ matrix.os }}');
  assert.deepEqual(ci.jobs['cross-platform'].strategy.matrix.os, [
    'windows-latest',
    'ubuntu-latest'
  ]);
});

test('both workflows use the trusted composite GitHub CLI action', () => {
  const dependency = parse(read('workflows/dependency-auto-merge.yml'));
  for (const steps of [ci.jobs.release.steps, dependency.jobs['dependabot-dev-deps'].steps]) {
    const action = steps.findIndex((step) => step.uses === './.github/actions/ensure-gh');
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    assert.ok(action >= 0);
    assert.equal(checkout.with['persist-credentials'], false);
    assert.ok(steps.indexOf(checkout) < action);
  }
  const checkout = dependency.jobs['dependabot-dev-deps'].steps.find((step) =>
    step.uses?.startsWith('actions/checkout@')
  );
  assert.equal(checkout.with.ref, '${{ github.event.pull_request.base.sha }}');
  const composite = parse(read('actions/ensure-gh/action.yml'));
  assert.equal(composite.runs.using, 'composite');
  const step = composite.runs.steps[0];
  assert.equal(step.shell, 'bash');
  assert.match(step.run, /GH_VERSION=2\.102\.0/);
  assert.match(step.run, /grep " \$\{ASSET\}\$" "\$\{CHECKSUMS\}" \| sha256sum -c -/);
  assert.match(step.run, /ln -sf "\$\(command -v gh\)"/);
});

test('Dependabot does not ignore uuid when neither lockfile contains it', () => {
  for (const file of ['../package-lock.json', '../tools/publish/package-lock.json']) {
    assert.doesNotMatch(read(file), /"(?:[^"\n]*\/)?uuid"\s*:/);
  }
  const dependabot = parse(read('dependabot.yml'));
  assert.ok(!dependabot.updates[0].ignore.some((entry) => entry['dependency-name'] === 'uuid'));
});

test('the secret rotation reminder tests the parser, installs nothing and files issues with narrow permissions', () => {
  const rotation = parse(read('workflows/secret-rotation-reminder.yml'));
  const job = rotation.jobs.remind;
  assert.equal(job['runs-on'], '${{ fromJSON(vars.LINUX_RUNNER_LABELS) }}');
  assert.deepEqual(job.permissions, { contents: 'read', issues: 'write' });

  const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  const setupNode = job.steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
  assert.equal(checkout.with['persist-credentials'], false);
  assert.equal(setupNode.with['node-version'], 22);
  const ciSteps = ci.jobs['build-test'].steps;
  assert.equal(
    checkout.uses,
    ciSteps.find((step) => step.uses?.startsWith('actions/checkout@')).uses
  );
  assert.equal(
    setupNode.uses,
    ciSteps.find((step) => step.uses?.startsWith('actions/setup-node@')).uses
  );

  assert.ok(job.steps.some((step) => step.run === 'node --test scripts/*.test.mjs'));
  const file = job.steps.find((step) => step.run === 'node scripts/secret-rotation-remind.mjs');
  assert.ok(file);
  assert.equal(file.env.GH_TOKEN, '${{ github.token }}');
  assert.equal(file.env.GH_REPO, '${{ github.repository }}');
  for (const step of job.steps) {
    assert.doesNotMatch(
      step.run ?? '',
      /npm (ci|install|run)/,
      'the job must not install or run dependencies'
    );
  }
  assert.equal(rotation.on.workflow_dispatch.inputs['dry-run'].default, true);
});

test('CI runs the rotation calendar tests on every pull request', () => {
  const steps = ci.jobs['build-test'].steps;
  const scripts = steps.find((step) => step.run === 'node --test scripts/*.test.mjs');
  assert.ok(scripts, 'the build-test job must run the parser and runner tests');
  const setupNode = steps.findIndex((step) => step.uses?.startsWith('actions/setup-node@'));
  assert.ok(steps.indexOf(scripts) > setupNode);
});

test('the parser tests are named one by one, because Node 22 cannot run a directory', () => {
  // Node 22 reads a directory argument as a module and fails, so the test
  // files are named by the glob the shell expands. The shell has to be bash
  // for that, so both steps say so.
  const rotation = parse(read('workflows/secret-rotation-reminder.yml'));
  for (const steps of [ci.jobs['build-test'].steps, rotation.jobs.remind.steps]) {
    const scripts = steps.find((step) => step.run === 'node --test scripts/*.test.mjs');
    assert.ok(scripts, 'the step must name the test files');
    assert.equal(scripts.shell, 'bash', 'the shell expands the glob');
    assert.doesNotMatch(scripts.run, /node --test scripts\/(\s|$)/);
  }
});

test('the secret rotation reminder stays monthly, dry by default and serialized', () => {
  const rotation = parse(read('workflows/secret-rotation-reminder.yml'));
  assert.deepEqual(rotation.on.schedule, [{ cron: '0 9 1 * *' }]);

  const file = rotation.jobs.remind.steps.find(
    (step) => step.run === 'node scripts/secret-rotation-remind.mjs'
  );
  assert.ok(file);
  assert.equal(file.env.DRY_RUN, '${{ inputs.dry-run }}');
  assert.equal(rotation.on.workflow_dispatch.inputs['dry-run'].default, true);

  // The group has to be the workflow name alone: a group that holds the run
  // id is unique per run and serializes nothing.
  assert.equal(rotation.concurrency?.group, '${{ github.workflow }}');
  assert.equal(rotation.concurrency['cancel-in-progress'], false);
});

test('Open VS X publishing fails closed: environment-gated, read-only, token only in step env', () => {
  const ovsx = ci.jobs['publish-ovsx'];
  assert.ok(ovsx, 'the tag pipeline has a publish-ovsx job');
  assert.equal(ovsx.needs, 'publish', 'publish-ovsx runs only after the Marketplace publish');
  assert.equal(
    ovsx.environment,
    'marketplace',
    'the job runs in the environment that can hold OVSX_PAT behind a required reviewer'
  );
  assert.deepEqual(
    ovsx.permissions,
    { contents: 'read' },
    'publish-ovsx gets no write scope and no OIDC token scope'
  );
  assert.equal(ovsx.env, undefined, 'the token must not be hoisted to job-level env');

  // No GitHub release is cut unless both marketplaces accepted the build.
  assert.deepEqual(ci.jobs.release.needs, ['publish', 'publish-ovsx']);

  // The secret expression may appear only in a step env block, and no run script may
  // contain it — not the literal expression (which would work inline) and not the shell
  // variable on a command line, where the token would land in a process list.
  const refs = JSON.stringify(ovsx).match(/\$\{\{\s*secrets\.OVSX_PAT\s*\}\}/g) ?? [];
  assert.equal(
    refs.length,
    2,
    'OVSX_PAT is read by exactly the require step and the publish step only'
  );
  for (const step of ovsx.steps) {
    assert.ok(
      !/secrets\.OVSX_PAT/.test(String(step.run ?? '')),
      `the token expression never appears in the run block of "${step.name ?? 'unnamed step'}"`
    );
  }

  const requireIndex = ovsx.steps.findIndex((step) => step.name === 'Require the Open VS X token');
  const publishIndex = ovsx.steps.findIndex((step) => step.name === 'Publish to Open VS X');
  assert.ok(requireIndex >= 0, 'the fail-closed require step exists');
  assert.ok(publishIndex >= 0, 'the publish step exists');
  assert.ok(requireIndex < publishIndex, 'the token is checked before anything publishes');

  const requireStep = ovsx.steps[requireIndex];
  assert.equal(
    requireStep.env.OVSX_PAT,
    '${{ secrets.OVSX_PAT }}',
    'the require step reads the token only from its env block'
  );
  assert.match(
    requireStep.run,
    /exit 1/,
    'a missing token stops the job before anything publishes'
  );

  const publishStep = ovsx.steps[publishIndex];
  assert.equal(
    publishStep.env.OVSX_PAT,
    '${{ secrets.OVSX_PAT }}',
    'the token is passed only as env'
  );
  assert.ok(
    !/OVSX_PAT/.test(publishStep.run),
    'the publish script never mentions the token, on the command line or anywhere else'
  );
  assert.equal(publishStep['continue-on-error'], false, 'a failed Open VS X publish fails the run');
  assert.match(
    publishStep.run,
    /--skip-duplicate/,
    'a re-run converges after an ambiguous failure'
  );
});

// The coverage floors are what keeps coverage from slipping, and vitest.config.ts says
// "never lower them to make a PR pass" - but nothing failed when a pull request did exactly
// that. Pin them here so lowering one is a two-file change that review cannot miss. Raising
// a floor stays a one-file change to the config plus this pin, which is the deliberate path
// the config comment describes.
const coverageFloors = {
  'extension/vitest.config.ts': {
    lines: 82,
    statements: 81.5,
    functions: 80.5,
    branches: 76.5
  },
  'shared/vitest.config.ts': { lines: 96, statements: 95, functions: 96, branches: 87 },
  'designer-ui/vitest.config.ts': {
    lines: 67,
    statements: 67.9,
    functions: 70.5,
    branches: 59.1
  },
  'runtime-next/vitest.config.ts': {
    lines: 72.7,
    statements: 72.7,
    functions: 81.9,
    branches: 64.3
  }
};

// The block is located by brace matching, not by a non-greedy regex: a per-file glob
// threshold nested inside `thresholds` (vitest supports them) would otherwise truncate the
// match and hide a lowered global floor behind the nested `}`. Anything this parser cannot
// read fails loudly instead of passing silently.
const readThresholdsBlock = (source, file) => {
  const occurrences = source.split('thresholds:').length - 1;
  assert.equal(occurrences, 1, `${file} has exactly one coverage.thresholds block`);
  const open = source.indexOf('{', source.indexOf('thresholds:'));
  assert.ok(open >= 0, `${file} coverage.thresholds block is opened`);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        const block = source.slice(open + 1, index);
        assert.ok(
          !block.includes('{'),
          `${file} coverage.thresholds holds a nested object; pin its global floors here too`
        );
        return block;
      }
    }
  }
  assert.fail(`${file} coverage.thresholds block is never closed`);
};

test('no vitest config lowers a coverage floor below its pinned value', () => {
  for (const [file, pinned] of Object.entries(coverageFloors)) {
    const block = readThresholdsBlock(readRepo(file), file);
    for (const [name, floor] of Object.entries(pinned)) {
      const match = block.match(new RegExp(`${name}:\\s*([\\d.]+)`));
      assert.ok(match, `${file} still sets coverage.thresholds.${name}`);
      const actual = Number(match[1]);
      assert.ok(
        actual >= floor,
        `${file} coverage.thresholds.${name} was lowered from ` +
          `${floor} to ${actual}; coverage floors only go up`
      );
    }
  }
});
