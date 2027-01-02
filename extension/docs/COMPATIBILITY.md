# Compatibility

This extension talks to FileMaker through the FileMaker Data API. A server is compatible when it exposes the standard Data API under `/fmi/data`, accepts HTTPS requests from your machine or proxy, and the target database account has the `fmrest` extended privilege enabled.

## Release 1.17.0 validation

Automated tests of the changes in 1.17.0 ran on Windows and Linux with a mock FileMaker Data API, and the portal smoke check ran against a local Docker server. They have not been tried against a real FileMaker Server. The last checks on one are listed under 1.16.0 below.

## Release 1.16.0 validation

Release 1.16.0 was tried against a real FileMaker Server with test data. The [run record](https://github.com/SureForgeTech/sureforge-fm-data-api/pull/878#issuecomment-8122570977) on the release pull request, dated December 27, 2026, says what passed:

- **27 of 27 client checks passed.** The record does not name the checks, and does not say which of them wrote to the server.
- **14 of 14 publishing steps passed.** They published a form to a Linux server in Docker, checked a page without saving, sent one record, left one answer out, showed the record on the staff calendar, moved it by a day across a month end and back, refused an out-of-date or signed-out move, wrote the account checklist, and published a second version.
- The record count was the same before and after the run (**39**), and the leak scan was clean.

The same record names the published 1.16.0 package: SHA-256 `375dce3f4bed554184f41e0c46b6a8d525b371a94accc6d299d140319e778125` and release commit `a3b7ec5`, the same hash as the [release asset](https://github.com/SureForgeTech/sureforge-fm-data-api/releases/tag/v1.16.0). It does not say which build was tested on that server.

Not tested for 1.16.0: the new VS Code screens, and the calendar's look in a browser on that server. A live DigitalOcean account, a rented cloud server, and a public certificate were not tested either.

Automated tests of the changes in 1.16.0 also ran on Windows and Linux with a mock FileMaker Data API; the tag's [CI run](https://github.com/SureForgeTech/sureforge-fm-data-api/actions/runs/52122418008) is recorded there. The record says that run was expected to end red when its `marketplace` step was rejected, and it did: the `publish` job failed and `build-test` passed. Earlier runs are listed under 1.15.1 and 1.15.0 below.

## Release 1.15.1 validation

On December 24, 2026, a package built from commit `31e0ce1e` was tried in VS Code 1.151.1 on macOS against one self-hosted FileMaker Server and the **Contacts** test database. It has the same extension code as 1.15.1 except for the version number. A saved connection signed in after the extension was updated, the layouts and the fields of **Contact List** were listed, Query Builder in Browse returned all 39 records, and one record was read. Nothing was written. A find with search values, the templates and publishing were not tried there with 1.15.1. The 1.15.0 run below covered finds and publishing one template, **Contact Form**. The server version was not recorded.

Creating a DigitalOcean server was tested with a stand-in for DigitalOcean, not a live account.

## Release 1.15.0 validation

On December 24, 2026, the release passed 27 of 27 client checks against a self-hosted FileMaker Server and the **Contacts** test database. They covered layouts, scripts, paged reads, finds, session renewal, and creating, editing and deleting a record. The **Contact Form** template was then published to a throwaway Linux container. One submission saved one record with both answers in the right fields, sending it again did not make a second record, and a request from another website was refused. The test records were deleted, and the database had 39 records before and after. A script ran the extension's own connection and publishing code; the VS Code screens were not part of this run. The form had two questions, first and last name.

The connection screen and the other templates were tested with a mock FileMaker Data API. Publishing to a server was tested against a Linux container over SSH with a local certificate: first publish, publish again, a version that fails, and undo. A rented cloud server and a public certificate have not been tested with this release.

## Release 1.14.0 validation

We tested an event registration portal over HTTPS against FileMaker Server, including submission, staff readback, redeploy and rollback. A staging host on a separate network repeated HTTPS staff readback and rollback over a private connection. [Portal deployment test](https://github.com/SureForgeTech/sureforge-fm-data-api/issues/749)

The desktop run for the locked portal bundle passed 423 assertions with zero failures before the 1.14.0 version bump. [Desktop CI](https://github.com/SureForgeTech/sureforge-fm-data-api/actions/runs/49957016886/job/153982902291)

## Release 1.13.0 validation

On December 14–15, 2026, full desktop VS Code runs on macOS and Linux each passed 419 assertions with zero failures against a mock FileMaker Data API. The final VSIX from commit `00d7bb2` passed a focused packaged smoke run. That run installed the extension, built a portal, closed VS Code, started the portal on a local host, and verified a submission in the staff area. [Linux desktop run](https://github.com/SureForgeTech/sureforge-fm-data-api/actions/runs/49465847405) · [Release commit CI](https://github.com/SureForgeTech/sureforge-fm-data-api/actions/runs/49473787199)

Chrome submitted all ten starters against synthetic data. All ten layout previews passed view, create, edit and delete with datastore readback. The 20 views were checked at phone, tablet and desktop widths. A local Docker deployment of a release candidate accepted a submission and verified the record against a mock server. Live FileMaker Server writes and a cloud-to-FileMaker connection remain unverified for template 29.

## Real-server runs

These runs used one self-hosted FileMaker Server over HTTPS with a publicly trusted certificate and a full-access account. The FileMaker Server version was not recorded because the server's `productInfo` response carries no version. Ask the administrator for the installed version when you report a test.

### Real-server run on 2026-12-06

- The extension client passed **28 of 28 checks** with `npm run real:check -w extension`. It signed in, listed layouts, read metadata, listed and found records, created and read back a record, edited it with its modification ID and deleted it. A stale edit was refused with code 306. Sign-out closed the session, and FileMaker refused the old token with code 952.
- A portal generated with portal template version 26 (an earlier run that day) passed **26 of 26 HTTP checks** against the same database, run on the maintainer's own computer. It covered the form, list, search, record page and a new contact; a resent submission created only one contact, a cross-site submission was refused, and staff sign-in worked. Separate checks showed the pages sent the new protective headers (no framing, no referrer, no content sniffing) and the layouts page was not served. The test contact was deleted afterwards, leaving 38 records as before.
- A connection made from a Claris ADK `adk.json` file passed **22 of 22 checks**. This tested the connection from that file.
- On 2026-12-07, Claris's ADK 0.18.0 with FileMaker Pro 26.1.2 created a project for a local copy of the Contacts file and then added the hosted file. The extension's project reader read both `adk.json` entries (one local, one hosted with its account name) without issues. The code behind **FileMaker: Add Web Portal Guidance for AI Agents** added its section after ADK's own `AGENTS.md` text without changing it, and the section stayed in place after `adk connect` and `adk doctor` ran again.

Later runs on 2026-12-06 used a portal generated from main with **template 27**, against the same self-hosted FileMaker Server and the **Contacts** test database. The server version was not recorded. These portals ran on the maintainer's own computer.

- **All-controls contact form: 54 of 54 HTTP checks passed.** The checks covered radio buttons, checkbox sets, a drop-down, required fields, help text, show-when rules, file upload, pages, branding, phone and email portal rows, a public record page, view-only and editing staff, stale-edit refusal and cleanup.
- **Concealed-field form: 7 of 7 checks passed.** The form used a FileMaker field set to conceal typed values.
- **Date picker: 34 of 34 checks passed.** A FileMaker date field shown as a drop-down calendar refused bad dates, saved 29 Feb 2024 and read it back. The public page and staff area showed `2024-02-29`. View-only staff could not change it; editing staff could change and clear it, and other edits left it untouched.

All records created by these later runs were deleted afterwards.

### Real-server run on 2026-12-05

The **Contacts** test database had 39 records, the **Contact List** and **Contact Details** layouts, value lists, portals and a container field.

- **Extension client.** This run went directly to the maintainer's own test server. The script (`npm run real:check -w extension`) read the password from the system keychain and printed no record values. The morning script passed 26 of 26 checks. The script gained checks later that day and passed 28 of 28 against the same server. The current script has 28 checks with `FM_WRITE=1` and 22 in read-only mode with a suitable test layout and the wrong-password probe enabled.
  - The checks covered product info before signing in, a readable wrong-password error, sign-in, listing layouts and scripts, layout details, paged reads and reading one record. Finds covered matches, sorted matches, no matches (an empty list) and an omit-only search. An unknown layout gave a readable error. Reconnecting issued a new token and closed the earlier session, an expired session was renewed, and signing out closed the session on the server. The script created an ordinary record, read it back, edited it with its modification ID, checked that a stale edit was refused, found the record by exact text and deleted it.
- **Generated portal, 26 of 26 HTTP checks passed.** The extension generated the portal from **Contact Details**, using **First Name**, **Last Name**, **Company**, **Job Title** and **Website**, with drop-down options from the FileMaker value lists. The maintainer built it with `next build`, ran `next start` on their own computer with access limited to that computer, and looked at the pages in a browser. The form loaded without showing the layout name, the home page was neutral, and sample forms were unavailable. The list showed only the allowed fields and split 39 records over two pages with different records. Search narrowed the list and returned an empty list for no matches. A record page loaded, a missing record showed “not found”, and an odd record ID was refused.
- **Portal submissions and staff access.** A contact submitted through the form was saved in FileMaker and appeared in the list straight away. Resending the same submission created only one contact. The portal politely refused a value outside the drop-down list, a submission from another site and an unknown field. The staff page denied framing, hid field names before sign-in, refused a wrong password and required sign-in for the list. The new contact appeared in the list after sign-in.

[FileMaker responses observed during the run](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/docs/FILEMAKER_FAILURE_MODES.md#real-server-observations-2026-12-05)

### Real-server run on 2026-10-21

The checks included a find with no matches (HTTP 200, FileMaker code 401, empty data), text and field behavior, and **Diagnose Connection** with a valid Let's Encrypt certificate and TLS 1.2. [FileMaker responses observed during the run](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/docs/FILEMAKER_FAILURE_MODES.md#real-server-observations-2026-10-21)

## Server Matrix

| Platform                                  | Data API path                               | Status                          | Notes                                                                          |
| ----------------------------------------- | ------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------ |
| FileMaker Server 19.x                     | `/fmi/data`                                 | Expected to work                |                                                                                |
| FileMaker Server 20.x                     | `/fmi/data`                                 | Expected to work                |                                                                                |
| FileMaker Server 21.x                     | `/fmi/data`                                 | Primary target                  | The extension and its mock use the 21.x Data API documentation as a reference. |
| FileMaker Server 22.x                     | `/fmi/data`                                 | Expected to work                |                                                                                |
| FileMaker Cloud                           | `/fmi/data`                                 | Claris ID sign-in not supported | Ask Claris or your administrator which sign-in options your tenant accepts.    |
| Custom proxy in front of FileMaker Server | Proxy-defined, upstream usually `/fmi/data` | Expected to work                | The proxy needs to preserve Data API behavior.                                 |

If you find a version-specific failure, share the FileMaker Server version, operating system, deployment type and redacted Output panel logs. [Share a test report](https://github.com/SureForgeTech/sureforge-fm-data-api/issues/new?template=real-server-report.yml)

## Help us test on your server

We've tested on one server. FileMaker Server versions and setups differ, and ten minutes from you helps everyone. A run with the installed version recorded would help us cover FileMaker Server 19, 20, 21 and 22.

1. In VS Code, select your test connection, run **FileMaker: Test My Server** and choose **Run read-only test**. Skip the script prompt for a read-only run. Choose **Copy report with server address hidden** and review layout and field names before sharing.
2. Build a form from your own test file. Choose **Save to FileMaker** and submit one test record. Publish to a test web host if you can. [The path to a FileMaker web portal](WEB_PORTAL_PATH.md)
3. If you develop the extension, run `npm run real:check -w extension` from a clone. Follow the setup below.

Share what you tried, the results, the FileMaker Server version, operating system and host type. Hide server names and keep passwords and customer data out of the report. [Share a test report](https://github.com/SureForgeTech/sureforge-fm-data-api/issues/new?template=real-server-report.yml)

### Run the developer checks

1. Use a test database with disposable data and an account with the `fmrest` extended privilege. The layout needs at least three records for the full paging check. If the chosen text field is empty on the first page, set `FM_TEXT_FIELD` to a field with a value and run the check again.
2. Run `npm ci` at the root of the clone. On macOS, set `FM_KEYCHAIN_SERVICE` to the name of a generic password for `FM_ACCOUNT` and leave `FM_PASSWORD` unset. Otherwise, use your shell's password prompt to keep the password out of shell history.

   ```bash
   IFS= read -rs FM_PASSWORD; export FM_PASSWORD
   FM_SERVER=https://fm.example.com FM_DATABASE=YourTest FM_ACCOUNT=tester npm run real:check -w extension
   ```

   On Windows, run the following in PowerShell. `Read-Host -MaskInput` needs PowerShell 7.1 or newer.

   ```powershell
   $env:FM_PASSWORD = Read-Host -MaskInput "Password"
   $env:FM_SERVER = "https://fm.example.com"
   $env:FM_DATABASE = "YourTest"
   $env:FM_ACCOUNT = "tester"
   npm run real:check -w extension
   ```

   Use `npm run real:check` if you run from `extension/`. The script is read-only by default. Set `FM_WRITE=1` to also create, edit and delete one marked record. Choose the test layout and text field with `FM_LAYOUT` and `FM_TEXT_FIELD` if the defaults do not suit your database. Set `FM_HIDE_SERVER=1` to hide the server address in the report. If your password is refused, the script stops after the first failed sign-in. If it works, the script tries one wrong password, which can count toward an account lockout. Set `FM_SKIP_BAD_PASSWORD=1` to skip that second attempt.

## Feature Notes

| Feature                                                                        | Compatibility note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direct Data API sessions                                                       | Requires HTTPS reachability and an account with `fmrest`. The default API base path is `/fmi/data`. The December run checked sign-in, session replacement, renewal and sign-out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Create, edit and delete an ordinary record                                     | Passed in the December direct-client run, including refusal of a stale edit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Container fields                                                               | Container metadata and URLs are supported. Record Editor and Record Viewer open links only on the selected connection's own server. Reachability still depends on networking and certificates.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Create Record portal rows                                                      | 1.9.0 can create new related rows with the parent on direct connections. Existing related rows are not edited; proxy connections do not support it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Value lists                                                                    | Value list discovery depends on FileMaker layout metadata returned by the Data API. Layout-specific or privilege-filtered value lists may differ by account.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Scripts                                                                        | Script listing and execution depend on the account's privileges and the script being available to the selected layout/database context.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| OAuth / SSO                                                                    | Direct mode currently uses FileMaker username/password credentials stored in VS Code SecretStorage. OAuth or SSO-specific flows are not implemented; use a compatible proxy if your organization requires custom identity handling.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| FileMaker Server's default certificate, self-signed or private-CA certificates | In the connection wizard, trust the one certificate by its fingerprint (**Trust this certificate**, shown by Test Connection; direct connections work with every `http.proxySupport` setting), or set a custom CA certificate file under **Certificates (advanced)** for a company authority whose certificate names the server. A CA file alone does not work for FileMaker's default certificate (it has no host names). Both are per profile, `https://` only, and never come from a template or workspace file. A pinned certificate is not used through an HTTP proxy. Older **Allow self-signed** profiles still use an applicable `HTTPS_PROXY` environment proxy with `override`, `fallback`, `on` or `off`; `NO_PROXY` can exclude a server. An unreachable proxy is reported as a proxy connection problem. Changing proxy support does not disable an environment proxy. See the [User Guide](./USER_GUIDE.md#certificates). |
| Linux-hosted FileMaker Server                                                  | Expected to work when the standard Data API endpoint is enabled and reachable. Validate SSL certificates, firewall rules, and container URL reachability.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## Operating Systems

The extension runs on macOS, Windows and Linux desktops (VS Code 1.96 or newer).

| Platform      | What is tested automatically                                                                                                                                                                                                                                              | Notes                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Windows (x64) | Every pull request and push to `main`: build, lint, type check, the unit and integration tests with coverage (including real named pipes, directory junctions, read-only files and the MCP shim), and the VSIX package check, on a GitHub-hosted `windows-latest` runner. | —                                                  |
| Linux (x64)   | The same, on `ubuntu-latest` (the required `build-test` check also runs there).                                                                                                                                                                                           | —                                                  |
| macOS         | Not in CI. It is the platform the extension is developed on, so the tests are run there by hand; the Unix-socket tests also run on Linux in CI.                                                                                                                           | Intel and Apple silicon are both expected to work. |

The first-run VS Code smoke journey runs in GitHub CI on Linux against the mock (test the connection, save the profile, connect, run the first query). The wider UI journeys also have a Linux CI job against the mock. The December script and portal checks used the real server described above.

Known platform limits:

- **AI server for MCP clients on Windows.** The server listens on a named pipe with a random 128-bit name, and every connection must send the per-session token from the discovery file. Node cannot set an access control list (ACL) on a pipe, and Windows has no file modes, so the Unix checks (socket mode 0600 in a folder of mode 0700 that you own) have no Windows equivalent: access control there is the token plus the secrecy of the pipe name. The discovery file holds the token and lives in the extension's global storage under your user profile, which inherits the profile's access rights (you, SYSTEM and administrators); the extension does not change them. Do not point `--dir` at a shared folder. A program that runs as you can read the token, as on every platform.
- **`node` must be on the PATH of the MCP client.** The copied MCP configuration runs `node` (18 or newer) with the bundled shim. VS Code's own Electron runtime is not used for this.
- **Remote windows are not supported** for the AI server (SSH, WSL, Dev Containers, Codespaces): the extension host runs on the remote machine while the MCP client runs on yours, so the local pipe or socket cannot be reached. The command says so and does not start.
- **Links.** Writes that go through a symbolic link or a directory junction are refused on every platform. On Windows, creating a directory symbolic link needs administrator rights or Developer Mode, a junction does not; both are refused the same way.
- **Read-only files.** A file marked read-only is updated in place of the old one and stays read-only on every platform (on Windows a rename over a read-only file needs the attribute cleared first, which the extension does for the moment of the replacement).
- **Case-insensitive file systems.** Windows and default macOS volumes treat `Layout.ts` and `layout.ts` as one file. Layout names that differ only in letter case now get separate generated type files with short hash suffixes, so their output does not overwrite each other.
- **Reserved Windows names.** Generated file names avoid `CON`, `NUL`, `COM1` and similar names, and configured paths containing them, drive-relative paths (`C:x`), alternate data streams (`file:stream`), short names (`GIT~1`) or a trailing dot or space are refused.
- **Line endings.** Generated files are written with LF. A repository checkout on Windows keeps LF (`.gitattributes` sets `eol=lf`), and checks that compare generated files with committed ones ignore CRLF.

To check your own machine, run the same commands as CI (see [CI.md](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/docs/CI.md#cross-platform-job)).

## Version Selection Guidance

- Leave **API Base Path** set to `/fmi/data` unless your proxy or server deployment requires a custom route.
- Leave **API Version** set to `vLatest` unless you need to pin behavior for a specific server version.
- Test each saved profile after changing server version, credentials, proxy settings, SSL certificates, or firewall rules.
- Run the [smoke test](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/QA/SMOKE_TEST.md) against at least one representative server before rolling the extension out to a team.

## Reporting Gaps

When reporting a gap, include:

- FileMaker Server or FileMaker Cloud version
- Server operating system and deployment type
- Extension version and VS Code version
- Direct mode or proxy mode
- The affected Data API operation
- Redacted Output panel logs

[Share a test report](https://github.com/SureForgeTech/sureforge-fm-data-api/issues/new?template=real-server-report.yml)
