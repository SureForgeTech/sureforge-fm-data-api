# CI, budgets and dependencies

What the project's automated checks are, the limits they enforce, and how dependency updates are handled. The workflows are in `.github/workflows/`. For the release jobs, see [RELEASE.md](./RELEASE.md).

## Workflows

| Workflow                       | When                                       | What it does                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`                       | pull requests, pushes to `main`, tags `v*` | `build-test`, `cross-platform` and `e2e-ui-smoke` (the short first-run smoke) always, and `e2e-ui` (the full real-desktop suite) weekly, on demand, for `v*` tags, and for pull requests that change `extension/e2e-ui/`. For `v*` tags also `package`, `publish` (environment `marketplace`), `publish-ovsx` (Open VS X, needs the `OVSX_PAT` secret) and `release`. |
| `api-docs.yml`                 | push to `main`                             | Builds the documentation website and the TypeDoc API reference and deploys both to GitHub Pages: <https://sureforgetech.github.io/sureforge-fm-data-api/api/>.                                                                                                                                                                                                        |
| `dependency-auto-merge.yml`    | Dependabot pull requests                   | Enables auto-merge for safe dev-dependency updates (see below).                                                                                                                                                                                                                                                                                                       |
| `entra-identity-id.yml`        | manual                                     | One-off helper for the Entra publishing setup ([job aid](./JOB_AID_ENTRA_PUBLISHING.md)). Delete it when the setup is done.                                                                                                                                                                                                                                           |
| `secret-rotation-reminder.yml` | monthly, or manual                         | Reads the rotation calendar in [SECRETS.md](./SECRETS.md) and files a reminder issue about 30 days before a tracked credential is due. A manual run has a `dry-run` input that prints what it would file.                                                                                                                                                             |

Fork pull requests run `build-test` and `e2e-ui-smoke` on `ubuntu-latest`, and `cross-platform` on hosted Windows and Ubuntu runners. These jobs select hosted runners directly so fork CI does not depend on a repository runner variable. Jobs that still reference `LINUX_RUNNER_LABELS`, including the tag release jobs, use the repository's JSON array of runner labels.

The two real-desktop jobs `e2e-ui-smoke` and `e2e-ui` are the other exception: they name `ubuntu-latest` directly, because they drive a real VS Code under `xvfb-run` and need the GitHub-hosted Linux image with `xvfb-run` and the X libraries installed. GitHub-hosted runners are free for a public repository. If this repository ever becomes private, move both jobs to a self-hosted Linux runner that has those packages before the self-hosted-only rule applies.

Every `setup-node` step in `ci.yml` sets `package-manager-cache: false`, so each job reinstalls from the lockfile instead of reusing the runner's npm cache. That is deliberate: it clears zizmor's cache-poisoning finding (see #357). It is why `ci.yml` runs `npm ci` in seven jobs and why a run takes about ten minutes; do not turn the cache back on to shave that without reading #357 first.

CI concurrency groups use the workflow name and pull request number, or the run ID for other events. Only pull request runs cancel earlier runs in their group; pushes to `main` and tags do not cancel earlier runs.

The `release` job and the dependency auto-merge workflow use the composite action `.github/actions/ensure-gh`. It reuses an installed GitHub CLI or downloads version 2.102.0 for Linux amd64/arm64 and verifies its release checksum, exposing the executable at `$RUNNER_TEMP/gh-cli/bin/gh`. The auto-merge workflow checks out the trusted pull request base commit for this local action, with persisted credentials disabled.

The tagged release pipeline keeps its `extension-vsix` workflow artifact for 14 days after upload. The `publish`, `publish-ovsx` and `release` jobs download it, so environment approvals and failed-job retries must leave time for those downloads before it expires. This limit does not delete published GitHub release assets.

## Required status checks

The `main` rules require passing `build-test` and `e2e-ui-smoke` checks from GitHub Actions. The pull request branch must be up to date with `main`. The pull request also needs an eligible approval and resolved blocking review threads. CodeRabbit feedback is advisory.

After checkout and Node 22 setup, `build-test` runs, in order: the rotation calendar parser and reminder runner tests (`node --test scripts/*.test.mjs`, the shell expands the glob because Node 22 reads a directory argument as a module and fails), `npm ci`, `npm audit --omit=dev --audit-level=high`, lint (`--max-warnings=0`), formatting (`npm run format:check`), workflow regression tests (`node --test .github/tests/ci.test.mjs`), the shared package build (`npm run build -w shared`; the extension imports `shared/dist`, which `npm ci` does not produce), the mock API contract (`npm run mock:check -w extension`), typecheck (the workspace TypeScript checks, including extension source and tests), `test:coverage` (Vitest, with coverage thresholds), build (shared output, esbuild bundles and webview assets), designer and runtime workspace tests (`npm test -w designer-ui -w runtime-next`, after shared is built), package check (`npm run package:check`: it first verifies that `extension/THIRD_PARTY_NOTICES.txt` is current, then runs `vsce package`), and the VSIX size budget. To run the checks locally (the size cap is enforced in CI):

```bash
node --test scripts/*.test.mjs
npm ci
npm audit --omit=dev --audit-level=high
npm run lint
npm run format:check
node --test .github/tests/ci.test.mjs
npm run build -w shared
npm run mock:check -w extension
npm run typecheck
npm run test:coverage
npm run build
npm test -w designer-ui -w runtime-next
npm run package:check
```

Lint and coverage cover every workspace. `npm run lint` and `npm run test:coverage` run the script of each workspace that has one, every workspace of the root manifest declares a `lint` script, and the workspaces that have tests also declare a `test:coverage` script. The ESLint setups are `shared/eslint.config.mjs`, `designer-ui/eslint.config.mjs` and `runtime-next/eslint.config.mjs`; the coverage floors of `designer-ui/` and `runtime-next/` live in their own Vitest configs and may only go up. `.github/tests/ci.test.mjs` fails if a workspace drops one of those scripts, or if a script only pretends to do the work (a `lint` script that does not run ESLint, a `test:coverage` script that does not measure coverage), because the root gate would then quietly stop covering it.

If you add a check that should block merges, add its context to the branch protection rule for `main` in the same change, and update this page. A custom guardrail is worth adding when lint, the compiler and the tests cannot express the rule (for example a settings change that must come with a migration).

## Cross-platform job

After checkout and Node 22 setup, `cross-platform` runs on `windows-latest` and on `ubuntu-latest` (`fail-fast: false`, `permissions: contents: read`), in order: `npm ci`, `npm run build`, `npm test -w designer-ui -w runtime-next` (after shared is built), `npm run lint`, `npm run typecheck`, `npm run test:coverage` and `npm run package:check`. It does not run the formatting check, dependency audit, workflow regression tests, mock API contract check or VSIX size budget (those stay in `build-test`), and it never touches the release jobs.

The required `build-test` job depends on both matrix jobs succeeding. A failure on either operating system blocks merge. Treat a red `cross-platform` run as a real bug on that platform: fix the product code or the test, and skip a test on a platform only with a stated reason and a test that covers the same behaviour there. Do not rename `build-test`.

Windows checks out with `core.autocrlf=true` (Git for Windows default), which is deliberate: that is what Windows contributors have. `.gitattributes` sets `eol=lf`, so the working tree still comes out with LF.

What the Windows run exercises that the others cannot: a real named-pipe MCP server and clients, the real shim over that pipe, directory junctions (`fs.symlink(..., 'junction')`), read-only file replacement, access rights read with `icacls`, and PowerShell-based process start times. What it cannot show: Windows on ARM, a non-English Windows, a user who is not an administrator (the runner account is one, so a directory symbolic link can be created there), another user connecting to the pipe, and the real VS Code interface.

To reproduce on your own Windows or Linux machine, use the same commands:

```bash
npm ci
npm run build
npm test -w designer-ui -w runtime-next
npm run lint
npm run typecheck
npm run test:coverage
npm run package:check
```

On Windows, run them in PowerShell or cmd.exe with Node 22 and Git on the PATH (Git for Windows also provides the `openssl` that the mock server's TLS tests use; without it those tests skip). To run one platform-specific file: `npx vitest run test/unit/windowsFilesystem.test.ts` inside `extension/`. To watch the CI run from a terminal: `gh run watch` and, for a failure, `gh run view --log-failed`.

## Real-desktop E2E jobs

Two jobs drive a real VS Code (downloaded by `@vscode/test-electron`) through Playwright's Electron support, with the built VSIX installed, against the mock Data API in `extension/test/mock-server/`. The mock is the only server they talk to, so no FileMaker Server is needed. Both run on Linux only, because the desktop needs a display and `xvfb-run` provides one, and both run in strict mode (`E2E_STRICT=1`): a missing prerequisite, such as no VS Code download or no VSIX, fails the job instead of passing it silently.

`e2e-ui-smoke` runs on every pull request, push to `main` and tag. It packages the VSIX and runs one journey, `extension/e2e-ui/journeys/j01b-first-run-happy-path.mjs`, selected with `E2E_ONLY=j01b`: add a profile, test the connection, save it, connect, and run the first query, all against the mock. It is short enough for every pull request, so the first-run path has a repeatable check. The smoke check is required on `main`.

`e2e-ui` runs the full suite (every journey in `extension/e2e-ui/journeys/`) on a weekly schedule, when started by hand, and before tagged releases. The tag `package` job depends on it, so a release is never published without a full real-desktop run.

It also runs on a pull request that changes anything under `extension/e2e-ui/` (a journey or the harness): such a pull request selects the full suite automatically. The small `e2e-ui-changes` job decides this by comparing the pull request's base and head. If that comparison fails, the full suite runs anyway. Pull requests that do not touch `extension/e2e-ui/` skip the full suite. The full suite is not a required check: read its result before merging a pull request that ran it.

Both jobs upload the run report, screenshots and VS Code logs from `artifacts/e2e-ui/` as a workflow artifact, whether they pass or fail.

## Budgets

- **VSIX size:** `build-test` fails above 3 MiB (3,145,728 bytes). See [BUNDLE_SIZE.md](./BUNDLE_SIZE.md) for the reasoning, how to raise the cap and how to trim the package.
- **Activation time:** a unit test fails when `activate()` takes more than 500 ms of in-process work. See [PERFORMANCE.md](./PERFORMANCE.md).

## Dependencies

Dependabot checks npm weekly (Monday 09:00 UTC) and GitHub Actions weekly. Root npm updates are grouped (`dev-dependencies`, `production-dependencies`, `security-patches`). Some packages (`axios`, `next`, `react`, `react-dom`, `zod`) have a 30-day cooldown. `@types/vscode` is ignored on purpose: it must stay compatible with the minimum `engines.vscode`, because `vsce package` fails when it is newer. Major updates to `nock` are ignored because version 15 changes interceptors and breaks the real-socket TLS and MCP tests; major updates to `@types/node` are ignored to keep types aligned with Node 22. The reasons are in `.github/dependabot.yml` next to each rule. The separate `/tools/publish` npm entry groups publish-tool updates with a seven-day cooldown. GitHub Actions minor and patch updates are grouped with a seven-day cooldown; major updates are ignored.

| Update                                                                                               | Handling                                                                                                                            |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Direct development dependency, patch or minor                                                        | `dependency-auto-merge.yml` enables auto-merge. GitHub merges once the pull request satisfies the required checks and review rules. |
| Production dependency                                                                                | Human review.                                                                                                                       |
| Any major version not ignored above                                                                  | Human review.                                                                                                                       |
| Security update                                                                                      | Human review, reviewed daily.                                                                                                       |
| Anything that changes the lockfile structure, build tooling or packaging output in a non-obvious way | Human review.                                                                                                                       |

The auto-merge workflow runs for pull requests whose author is `dependabot[bot]`, that target `main` and are not drafts. It does not bypass branch protection.

Review Dependabot security alerts each business day, grouped dev updates weekly and grouped production updates monthly. When a dependency is deliberately pinned or ignored, keep the reason in `.github/dependabot.yml`.
