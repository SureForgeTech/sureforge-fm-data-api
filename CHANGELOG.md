# Changelog

This file is the operator-facing release ledger. Every pull request adds one
line under `## Unreleased` with one of the allowed section labels, or
applies the `changelog-skip` label for a purely no-impact change. See EAS
§B2 Universal PR Essentials.

Allowed entry labels:

- `[BREAKING]` - incompatible API, data, deployment, or operator change.
- `[FEATURE]` - new user-visible or operator-visible capability.
- `[FIX]` - bug fix or compatibility repair.
- `[INTERNAL]` - tests, CI, docs, refactors, generated artifacts, or process.
- `[SECURITY]` - vulnerability fix, security control, or hardening change.

PR title prefix matches the highest-tier label added:
`[BREAKING]` -> `[major]`, `[FEATURE]` -> `[minor]`, others -> `[patch]`.

## Unreleased

### [BREAKING]

- None.

### [FEATURE]

- None.

### [FIX]

- The Script Runner keeps the layout the user had chosen: picking another connection no longer drops the layout the box showed, so a run does not go out against the first layout of that connection.
- A generated client keeps the same type and method names for a layout however the layouts were picked, so a regeneration in another order no longer points a method at another layout.
- Answering "Skip existing" no longer leaves a client that imports a types file that was skipped: the file that needs it is left alone too, and the command says why.

### [INTERNAL]

- The 1.17.0 release notes lead with the main features, describe a disconnect once, point at no issue number, and state the sign-in behaviour as a property of the feature that ships it. The upgrade notes, the user guide and the publishing guide now say that staff sign-in by code needs the ZIP deployment.
- The two conditions of the staff delete gate that had no test now have one, and the bridge refusal that a deployment gets is now covered by a test that fails when the refusal is removed.
- The shipped-hash ledger guard now knows the hashes of the current base branch, so it can see a hash that was dropped since the fixture was written.

### [SECURITY]

- A workspace profile template can no longer set an API base path or an API version path that points the request path somewhere the user cannot correct: such a template is refused with a warning.
- The staff sign-in code mail test waits for the message body at the stub relay instead of the DATA command count, so a slow machine can no longer make it read the code before the body arrives. No behaviour of the portal or the extension changes.

- [SECURITY] The development and publish tool chains use a fixed glob matcher. `@vscode/vsce` and `typedoc` still ask for minimatch 10, so the repository keeps a narrow npm override in `package.json` and `tools/publish/package.json` that pins minimatch 11.0.33 until those two packages ship a release that accepts 11.

## 1.17.0 (2027-01-01)

### [BREAKING]

- None.

### [FEATURE]

- FM Web forms can show records only: new records, and optionally staff changes, are refused on every route.
- Portal authors can let customers sign in with an emailed code and see only records that match their email address. An address that asks for more codes than the hour allows is told to wait and is given no code, so no code that could never be used is handed out, and the answer is the same for every address, registered or not. Download the ZIP and set up email on your host to publish these pages. (Runtime template 48.)
- Staff can sign in to the portal with a one-time code sent by email. It is off by default: set `FMWEB_STAFF_EMAIL_SIGNIN` to `1`, give the named accounts their addresses in `FMWEB_STAFF_EMAILS`, and the mail settings have to be there as well. A mistyped code can be corrected on the screen: the code field, the address and the error stay, and a new code is one button away. The mail that carries a code is stopped when its time limit passes, so no mail with a code that is no longer valid goes out. The password sign-in keeps working exactly as before.
- A new Customer Portal template has customer sign-in already set up. The customer and staff sign-in pages were redesigned and use the form's own colors. (Runtime template 48.)
- Forms can collect a signature, drawn or typed, and save it as a picture in a container field; signed-in staff see it on the record. A new Signed Form template starts with one. (Runtime template 48.)
- Changing a saved form's fields keeps record pages, customer sign-in, rules and staff views on the same FileMaker fields, and lists anything it has to turn off.

### [FIX]

- A staff dashboard whose sum is too large to be a number reports the dashboard as unavailable, the way the preview already did, instead of sending a total that arrives empty.
- An upload that carries two files is refused instead of taking the first file and dropping the other. Only the file part named `file` is the upload, as before, so a file that arrives under another name is refused too.
- The Script Runner keeps a record ID with the connection and the layout it was typed for: a run never carries the record of another layout or another connection, not even while the layouts of a new connection are still loading, and a record ID typed before the layouts arrive is kept and used with the layout the panel settles on.
- Generating snippets leaves a snippet file that holds a list of snippets as it is, instead of writing a file that lost the generated snippets and no longer parses as a snippet file.
- A published form no longer waits for the mail server to say goodbye after it has accepted an email.
- On a form with several pages, **Submit another** starts again on the first page, and file boxes no longer show the last person's file name.
- A page added in the FM Web App form editor never takes the identifier of a page the form already uses. It gets an identifier of its own after a page was removed, after a saved form is opened again, and when a form uses identifiers of another shape.
- A form saved with two pages sharing an identifier opens and saves again, even when fewer fields name that identifier than pages share it. The page that keeps the identifier keeps the field that named it, and a page that cannot keep a field of its own is shown as the page it shared the identifier with. No field of the form is lost.
- A page added in the FM Web App form editor never leaves a page without a field. The new page starts with the form's last field, and a page that would be left empty takes the last field of the page before it, so the questions keep their order and the form still saves. A form whose every page holds one field gets no new page, and the editor says why.
- Disconnecting now really disconnects: a sign-in that was still running when the user disconnected no longer signs the profile back in.
- A request whose session the server refused now signs in again for real, instead of trying the same refused session once more and failing with a bare error.
- Saved queries and the local bridge no longer keep a limit or offset below 1, which the FileMaker Data API refuses. Such a value is dropped from a saved query and reported by the bridge instead of failing the run.
- Disconnecting also wins over a sign-in that is between its check and the token it stores, and over a session renewal that is still running: the connection stays disconnected and the token is not left behind.
- A saved query that was stored with a limit or offset the Data API refuses is repaired when the extension starts, so a query saved long ago no longer fails every run.
- A disconnect no longer shows as a failed sign-in in the status bar.
- A disconnect now closes the session that the sign-in it stopped had opened on the server, so the server does not keep a session open that the extension has already forgotten.
- Requests that waited for a sign-in that failed now share one renewal between them, instead of each signing in again on the server.

### [INTERNAL]

- The decision record for staff record deletion now says what the gate checks today: the opt-in is host-wide, and the record version in a delete request comes from the caller and is not confirmed against the server. It also says the template keeps a preview-only delete path that a deployment cannot reach (ADR-0006).
- The README and the compatibility page now record what release 1.16.0 was tested against on a real FileMaker Server. The compatibility page links the run record.
- The web portal guidance for AI agents now matches Claris's current ADK documentation: it separates the `filemaker` CLI's headless [Full Access] schema connection from FileMaker Pro's Agent Access data connection (port 19080 or `FM_DEV_SERVER_PORT`), and adds the error 303 schema-lock, FileMaker Cloud local-copy and `adk doctor` notes.
- Give a staff calendar test a fixed date, so the checks no longer depend on the month they run in.
- Give the membership sign-up test a fixed date and pin the no-anchor staff calendar test to January 2027, so the checks no longer fail from 5 January 2027 UTC; every workspace's unit tests were run under five simulated dates.

### [SECURITY]

- The hosted staff portal never offered staff record deletion, and a hand-made delete request is now refused: the staff route answers every delete request with 403 before any FileMaker call, instead of the 400 it answered before. The staff screens show no delete control. The refusal holds even when the host sets `FMWEB_STAFF_DELETE_ENABLED=1`, until an atomic compare-and-delete is validated on a disposable fixture (ADR-0006).
- A portal published from an older template is refreshed by runtime template 48, so the staff route refuses a hand-made delete there too and answers with 403 instead of 400. A file you edited is left alone and reported.
- Sign-in by code answers every address the same way: an address that names a staff account, an address that names none and an address whose account was removed are counted in the same counters and get the same status, headers and words. The counters of the code path are bounded in number and in age, so a flood of addresses cannot grow the server without end nor push out the counter of the address it is attacking, and the password sign-in keeps working while they are full. Two staff accounts may not share one address: the portal refuses to run with such a setting and says why.

## 1.16.0 (2026-12-26)

### [BREAKING]

- None.

### [FEATURE]

- A published form can opt into a staff month calendar: the author picks a label field, a start Date field and optionally a different end Date field. Staff see a month grid and a matching list, with counts for skipped and out-of-month records. Signed-in editors can move an event one day earlier or later: the server compares the stored dates with the ones shown, refuses the move when they differ, and otherwise writes only the date fields with the record version it read. (Runtime template 46.)
- **A form with several pages checks every page on the server before the visitor moves on.** The server runs the same validation the final submission runs, over the page being left, and refuses it with the same errors. It reads no record, writes none and logs no answer, and it follows the pages the answers actually reach. The final submission stays the authority. (Runtime template 45.)
- A portal form can leave one text field out of the FileMaker write: the answer is checked on the server like any other, then dropped before the record is built and before any mail or script follow-up, so the value never reaches FileMaker and never appears in the confirmation. A required field cannot be left out - the record needs it - and the form editor refuses the setting with that reason. Runtime template 44 refreshes the changed files in existing portals on their next Prepare for publishing.
- An open form now checks the portal's own health version about once a minute and when its tab comes back, and offers to refresh only when a known release changed. The answers typed so far stay on the page while the visitor decides, the browser warns before a refresh or a closed tab would discard them, and no answer is saved to browser storage; an unknown version or a failed check shows nothing.
- Prepare for publishing now writes a least-privilege FileMaker account checklist into `DEPLOY.md`, built from the portal's own forms: the exact layouts, the related tables, the one script each form runs, and whether edit rights are needed. It also checks the account of the selected connection against every saved portal and warns when the account can see layouts or scripts no saved portal uses, separating what is allowed, what is refused and what it cannot tell. Creating the account and the privilege set stays a manual step in FileMaker Pro.

### [FIX]

- The page that matches template questions to FileMaker fields keeps its matches when a connection is renamed or another connection changes.
- A staff dashboard, timeline or calendar request that gets no answer shows an error on that screen instead of the sign-in, so an open record keeps what was typed.
- The FileMaker account check that Prepare for publishing runs now ends its message with the list of what the check cannot tell, and a saved portal it could not read stops it from calling any visible layout or script unused.

### [INTERNAL]

- Release notes, upgrade notes and the manual release steps for 1.16.0.
- The shipped-hash ledgers of the runtime template are compared with the base branch by scripts/check-shipped-marked-hashes.mjs, and a test keeps every hash the released ledgers recorded under the same file, so a merge can no longer drop a hash or file it under another file unnoticed.
- A new page, extension/docs/PORTAL_SECURITY.md, tells the person who runs a generated portal where the passwords live, what a portal stores, logs and sends, how the limits and the duplicate protection behave across a restart, and how to change a credential. The two portal guides and the deployment guide the bundle carries link to it.

### [SECURITY]

- Updated axios to 1.22.0 and hono, and parse5 in the publishing tool, to versions without their known advisories. The licence of the code axios adapted from proxy-from-env is reproduced in the third-party notices.

## 1.15.1 (2026-12-24)

### [BREAKING]

- None.

### [FEATURE]

- **Create a server on DigitalOcean from the publish page,** after showing its price. Tested with a stand-in for DigitalOcean, not yet with a live account.

### [FIX]

- **A sample submission appears on the public list right away,** and a published list refreshes at once after a submission. (Runtime template 42.)
- Small repairs to connection names and publishing again after an uncertain end.

### [INTERNAL]

- Release notes, upgrade notes and the manual release steps for 1.15.1, and a record of the 1.15.0 and 1.15.1 checks against a real FileMaker Server.

### [SECURITY]

- None.

## 1.15.0 (2026-12-23)

### [BREAKING]

- None.

### [FEATURE]

- The Marketplace page, a Moving from Claris Studio guide and a recorded demo journey for the first-connection-to-published-portal path.
- Choose a Template shows the twelve form templates as pictures and suggests a FileMaker field for each question. Project Tracker and Directory are new, and the public pages and staff area have a new design (runtime template 41).
- Publish Your Portal puts a prepared portal on a Linux server over SSH with automatic HTTPS and a live check, with publish again, undo and automatic return to the previous version, or saves a ZIP with everything needed to run it.
- The connection screen lists the files on the server and connects in one step, and opens on first use. The account is sent for the list only when the server asks for it. If you then select **Connect** for another file or server, it asks whether to add a connection or change the first one.
- Query Builder opens in Browse: Run lists the layout’s records with the current page size, start and sort and sends no find body. Find keeps FileMaker’s operators and never runs an empty request, and a saved query still opens Find or JSON.
- One layout workspace gathers a FileMaker layout’s fields (in layout order, with related portals and value lists), plain record browsing that sends no find body, and the way on to the existing find and script surfaces, opened from a new Open Layout Workspace command, the layout’s context menu, the FileMaker home, or by selecting a layout in Connections.
- A published public intake can be embedded on approved websites: the publisher lists exact HTTPS parent origins in `.fmweb/intake-embeddings.json` (validated at Prepare for publishing; wildcards, credentials, paths, queries and fragments are refused), and the generated `DEPLOY.md` includes copyable iframe markup. Only the opted-in `/intake/<id>` document omits `X-Frame-Options: DENY` and sends one `Content-Security-Policy` with `frame-ancestors` naming those origins; staff, record, API, upload, unlisted and private preview routes keep `DENY` and `frame-ancestors 'none'`. Runtime template 40 refreshes the changed files in existing portals on their next Prepare for publishing.
- Make a form from a FileMaker layout: right-click a layout in Connections and choose Create FM Web App to build a form directly from its writable fields, stored container field and portal related sections in layout order, titled with the exact layout name. The form opens in the existing editor for preview and save under an id derived from the layout, skipping the starter and field pickers; a layout with no writable fields explains why, and an existing saved app for a different layout is never overwritten.
- A published form can opt into a read-only staff timeline: the author picks a label field and two Date fields (start and end), and staff switch between week and month scales, move between ranges, and see clipped spans with a chronological list carrying the full dates. Integer calendar-day math avoids time-zone shifts, missing or reversed ranges are counted as skipped, incomplete reads report unavailable rather than partial ranges, and workspace grants are checked on every request. Runtime template 39 refreshes the changed files in existing portals on their next Prepare for publishing.
- Build a Portal now runs a read-only schema dry run before writing a release: saving a FileMaker-mapped form records a baseline schema snapshot, and Prepare compares every selected portal's mapping and snapshot against fresh metadata from the target environment's connection. Observed renames, removals, incompatible type changes and lost writability block Prepare and name every affected portal and exact field with a remap link; missing snapshots, cached-only metadata or unavailable field details are reported as unverified rather than a pass, and unaffected portals stay publishable.
- Publishers can group staff views into workspaces with a `workspaces.json` manifest for named staff accounts, served at `/workspaces` and `/workspaces/<id>`. One server-side resolver checks current grants on every request across staff sign-in, list, detail, edits, dashboards, CSV export and staff-only portal views; a view in two workspaces accepts either grant, views in no workspace are unchanged, invalid manifests fail closed, and grants never widen a view-only role. Runtime template 38 refreshes the changed files in existing portals on their next Prepare for publishing.
- A published form can opt into a staff dashboard: the author picks one mapped Number field to sum, one field to group by and an optional exact-match filter field. The server aggregates the complete authorized read (up to 10,000 records) and returns only the count, sum and group bars with a matching table, saying unavailable rather than showing partial totals when a read cannot prove completeness. Runtime template 37 refreshes the changed files in existing portals on their next Prepare for publishing.

### [FIX]

- A record opened from far down the staff list stays in view beside it, instead of appearing at the top of the page (runtime template 41).
- Confirmation emails work with a mail server given as an IP address. Existing portals get the change on the next Prepare for publishing (runtime template 41).
- The Script Runner now shows the script’s own `scriptResult` and `scriptError` in FileMaker terms (with any messages), instead of leaving the developer to read the request that carried the script.
- Reopening a saved layout-derived form from another FileMaker connection now marks the editor unsaved, explains the selected connection (and any mismatched field names), and binds and syncs that connection on save instead of leaving the previous active connection in place.
- Clicking a field row in the FileMaker Connections explorer now copies that field's exact name (spaces preserved) and shows the existing confirmation, matching the context-menu Copy Field Name command; layout rows keep expanding without copying.
- Simplify the connection wizard's first screen to profile name, server, database, account and password (Direct/Proxy toggle and proxy fields now sit under Advanced server options), and have Test Connection list layouts and scripts before closing its temporary session so an account that signs in with no visible layouts gets FileMaker `fmrest` and privilege-set guidance.
- Lead the empty Connections welcome view and the no-profile status-bar menu with Add Connection, and focus the Connections view with the connected file's layouts expanded after a successful Connect (failed or cancelled sign-in and Disconnect do not move focus).
- Distinguish failed and timed-out FileMaker follow-up scripts after a hosted form saves.
- Accept a pasted hosted database file name ending in `.fmp12` in the connection wizard by saving and testing the name without that suffix, refuse paths and `fmnet:` addresses in the database field, and explain that FileMaker client port 5003 is not the Data API HTTPS port before opening a connection.
- Staff timeline week ranges now start on the Monday containing the anchor day for pre-1970 dates as well as later dates (negative day offsets no longer skip to the following week).
- When an active portal release was edited in place (for example a `workspaces.json` changed inside `.fmweb/deploy/`), the release integrity error now names the changed file and the deployment guide points direct edits at a copied host bundle or `FMWEB_WORKSPACES_FILE`. An oversized or malformed staff dashboard summary from the private preview bridge now reports unavailable instead of an empty ok response.

### [INTERNAL]

- Add an opt-in test adapter for FileMaker Cloud sessions using Claris ID.

### [SECURITY]

- None.

## 1.14.0 (2026-12-17)

### [BREAKING]

- None.

### [FEATURE]

- Published portal bundles include a verified npm lockfile and a Node 22 container recipe for a repeatable deployment behind HTTPS.
- Portal authors can choose which saved forms a release includes and prepare a release directly from the saved form editor.
- A published form can opt into a staff grid beside the staff list: the author selects the columns, staff sort and filter the records the read returned, and edit one text or number cell at a time with the record's version. A stale version keeps the typing and says how to reload; forms without a grid keep the list they have.
- Public forms can jump ahead when a choice answer matches: a page sends the visitor to a later page instead of the next one, and any other answer walks on in order. A page the answers skip keeps its answers, related rows and uploads out of the saved record and every follow-up. Runtime template 33 refreshes the changed files in existing portals on their next Prepare for publishing.

### [FIX]

- Hosted forms preserve submission receipts across a restart. If FileMaker may have saved a record before its response was lost, retrying the same submission will not create another record. Runtime template 34 refreshes existing portals on their next Prepare for publishing.

- Portal record views now give each related section its own rows when FileMaker does not name the portal's context, instead of repeating the first section's rows in every section. A section that names a portal FileMaker does not return now stays empty instead of taking another section's rows. Runtime template 31 refreshes the changed files in existing portals on their next Prepare for publishing.
- A staff field can be marked read-only in the form editor, always or while another field equals a value. The server refuses a change while the record's stored or proposed state is locked, and an unchanged read-only value is left out of the write. Runtime template 32 refreshes the changed files in existing portals on their next Prepare for publishing.

### [INTERNAL]

- Keep TypeScript 7 out of automated dependency updates until the lint tooling supports it.

### [SECURITY]

- Update the Markdown renderer to address excessive processing on some inputs.

## 1.13.0 (2026-12-14)

### [BREAKING]

- None.

### [FEATURE]

- Switching a saved sample to FileMaker fields now shows which inputs, choices, conditions and steps will change. Record pages, confirmation emails, scripts and related rows start turned off in the new draft. You can cancel before opening it.
- Build a Portal can prepare a local version for a named environment, promote the same bundle to another environment, and roll back to its previous forms and layouts. Generated portals now answer `GET /api/health` with their release version, or `unknown` when release metadata is unavailable.
- Five more portal starters bring the set to ten: Contact Form, Support Ticket (radio buttons and a conditional question), Membership Sign-up (two steps and checkboxes), Suggestion Box (public list and detail pages) and RSVP (a number field and conditional questions). Each is synthetic and previews without a FileMaker server; saved apps are unchanged. Changing a saved multi-step form to FileMaker fields now puts the new fields on the first step and drops a step they leave empty, so the form saves as opened.

### [FIX]

- Generated portal forms now have five starter styles, clearer mobile controls, and a receipt that takes keyboard focus after submission. The layout preview labels Find All explicitly and separates Delete from Create.

- Long field labels keep their spacing when a portal resizes. A busy portal asks visitors to retry record-page requests when its form registry is temporarily full.

- The RSVP sample accepts whole guest counts from 0 to 99 or a blank answer. The Appointment Request sample accepts dates from today onward using the UTC calendar. Both forms show their limits beside the fields.

- Portal health reports the version embedded in the running build and returns HTTP 503 when FileMaker settings are missing or invalid. Only enabled public record views use the shared read limit.

- Publishing updates untouched runtime files from earlier templates. Hosted forms replace the starter’s sample receipt with a submission confirmation and retain custom receipt messages.

- Accepted appointment submissions can still return their original receipt on retry after the UTC date changes.

- Staff can keep historical dates when editing existing records. New appointment submissions still require today or a later date.

- Changing a form input type clears a date or guest-count rule that only applied to the previous input type.

- Publishing, promotion and rollback show the FileMaker destination, record-page access, staff permissions and whether the runtime differs from the installed template. A record page rule for a blank field matches only records where FileMaker explicitly returns a blank value. Hosted forms replace built-in sample instructions and keep custom copy.

- Generated ADK portal guidance directs deployment to the active release bundle and includes a version check after promotion or rollback.

- A portal release that has already been promoted is no longer reported as a failure when its staging folder cannot be removed afterwards; the release is reported and the leftover folder stays in `.fmweb/`.

- A settings file that holds something other than text for `filemaker.schema.hashAlgorithm` or `filemaker.typegen.outputDir` no longer breaks the extension: the first stopped it from activating at all, the second broke the type generator. Both now fall back to their default.

- A repository that turns `filemaker.enterprise.mode` off in its own settings can no longer make the extension look as though enterprise mode is off for someone who has it switched on: the Command Palette keeps the environment-set commands and About reports the enforced value. The setting's rule is that a workspace may only make it stricter.
- Six places that count things for the user now use the singular when there is exactly one: the Layout Inspector's portal tooltip, the jobs menu's "Copy failures" entry, the saved-query export message, and the Query Builder, Schema Diff and Record Editor webviews. They read "1 fields", "1 failed rows" and "Exported 1 saved queries." before.

- Fourteen more places that count things for the user now use the singular when there is exactly one: the FM Web metadata sync summary, the AI context summary and its log line, the batch export warnings, progress and job log, the batch-update modId confirmation and job log, the server self-test facts, the AI chat portal lines, the environment comparison report, the AI record confirmation, the offline status-bar cache warning and the AI tool input-validation errors. They read "1 layouts", "1 values were not exported", "1 rows were skipped" and "more than 1 hours old" before.
- About now reports enterprise mode exactly as the extension enforces it, including when a repository enables it in `.vscode/filemaker.config.json`; the diagnostics report labels its settings block as configured values so it cannot contradict the version details above it.

- About no longer shows enterprise mode as on when nothing enforces it: a hand-edited settings file holding `"filemaker.enterprise.mode": "true"` as text used to make About say "on" while the extension read the same value as off, and the effective-settings report put that same truthy value where a boolean belongs. Both now compare the setting exactly the way the extension enforces it.

### [INTERNAL]

- The generated portal deployment guide now also tells the operator to forward the scheme (`proxy_set_header X-Forwarded-Proto $scheme;`): the app sends HSTS only when it sees the request as HTTPS, which it learns from that header, so a proxy that forwarded only `Host` left a portal served over HTTPS without it.
- Documentation and comments now match what the code does: the preview runs every request and every WebSocket upgrade (live reload included) through the launch-link cookie and Host gate before Next.js sees it, rather than leaving live reload outside the check; and the staff sign-in hold-off comment no longer claims a successful sign-in resets the counter or that the counter is per credential, neither of which the code does.

### [SECURITY]

- [SECURITY] Prepare for publishing requires approval of the exact FileMaker mappings for every bundled form and blocks saved samples. Publishing stops and names runtime additions or unverified lockfiles that would be left out.

- A published portal's public record reads are now limited to one budget of 120 a minute per server process (`FMWEB_LIST_MAX_PER_MINUTE` to change it), counted at the proxy for the record pages and the JSON routes. Before, nothing limited them: an unauthenticated loop over more than sixteen published forms drove a full FileMaker list walk per request. Over the budget the portal answers 429 with a `Retry-After` header, and the private preview is not limited.

## 1.12.1 (2026-12-07)

### [BREAKING]

- None.

### [FEATURE]

- None.

### [FIX]

- None.

### [INTERNAL]

- ADK docs, walkthrough and AI guidance now cite Claris's ADK help and explain the two connection types.
- ADK docs now record a test with ADK 0.18.0 and FileMaker Pro 26.1.2 (2026-12-07) instead of saying the kit has yet to be tried.
- The user-facing docs and release notes now say only what was tested.

### [SECURITY]

- Connecting from a Claris ADK project no longer pre-fills the ADK's Full Access account into the Data API connection wizard; it shows a reminder to use a limited fmrest account.

## 1.12.0 (2026-12-06)

### [BREAKING]

- None.

### [FEATURE]

- [FEATURE] Portal forms can collect related records: a contact's phone numbers, email addresses or addresses are saved into the FileMaker portal rows together with the contact, with each row checked on the server. Staff can see the rows.
- [FEATURE] Portal forms keep FileMaker's control styles: radio buttons, checkbox sets with several answers (saved the way FileMaker stores them) and date pickers, instead of turning every choice into a drop-down.
- [FEATURE] Open the Web Portal Guide from the extension, including from the new first walkthrough step and the Build a Portal picker. An ADK project gets a walkthrough step for connecting and adding guidance for coding agents.
- [FEATURE] Start a FileMaker connection from a hosted ADK project, add web portal guidance to AGENTS.md, and follow the new guide from planning through publishing.

### [FIX]

- [FIX] Web forms hide what is typed into a FileMaker field set to conceal its contents, and an optional radio question can be cleared with a "No answer" choice.
- [FIX] Date fields on web forms, including FileMaker calendar fields, now open the browser's date picker instead of a plain text box.
- [FIX] Staff can edit records that have a date: the staff screen read FileMaker dates in month/day/year order, so saving was refused and the date box showed blank (clearing it then erased the date). Published record pages and the staff export now show dates as YYYY-MM-DD; existing list or detail filter rules on a date field written as MM/DD/YYYY keep matching.
- [FIX] A published web form no longer turns away new submissions after taking 1,000 since its last restart; it forgets the oldest saved one instead, and never forgets a submission whose result was unclear. Prepare for publishing stops when the regenerate step is cancelled. Docs now say the published app needs Node.js 20.9 or later.
- [FIX] Portal forms no longer offer a value list's "-" divider as a choice, and a photo or file that was already used must be uploaded again instead of the contact being saved without it.
- [FIX] Batch update refuses a CSV with a stray quote and names the line; large jobs keep 500 log lines; the offline layout copy deletes old files; the stale-cache warning shows only in offline mode; messages offer the next step; offline refresh and type generation can be cancelled; the connection form adds https:// to bare addresses.
- [FIX] Build a Portal's Create and Edit open the form editor. The web portal guide covers server setup, a least-privilege account, certificates, hosting, limits, upkeep and published-portal troubleshooting; DEPLOY.md lists record pages. Real-server runs on 2026-12-05 and 2026-12-06 are recorded, and a real-server test report form invites others to help.
- [FIX] ADK connections accept both hosted address spellings and an optional file extension, reject names with invisible formatting characters, and show icon notation as text in file labels. Portal guidance preserves fenced code examples, and the connection wizard explains how to retry a blocked open request.
- [FIX] Reconnecting or retargeting a connection signs out its earlier FileMaker session. Direct connections keep numbers too long for JavaScript exactly as FileMaker sent them, including long calculated decimals such as 10/3; exports and the record viewer show those values as text.
- [FIX] Paging past the last record returns an empty page (a real FileMaker Server answers that with error 101). An answer that is not the Data API gets a clear message. Cancelling an export stops the request in progress. Container download failures and switched-off password storage are explained plainly. A download refused before any request leaves the connection's status alone, and number columns sort correctly when values differ only beyond JavaScript precision.
- [FIX] Published portals: a record list is kept for up to 30 seconds, so a change made directly in FileMaker can take that long to show (changes made through the portal show at once); a successful staff sign-in no longer resets the count of failed attempts.
- [FIX] Extension screens no longer lose typed work or mix up connections: the Record Editor asks before discarding unsaved changes; an over-long script parameter is refused instead of being dropped; the connection wizard keeps each connection's secrets and test result separate; the Record Viewer loads a second record; Layout Mode keeps its layout and an older layout file keeps one identity; stuck pager and Script Runner states recover.
- [FIX] Usability: messages offer the next step (Open Settings, Manage Workspace Trust, Connect, Show Jobs, Open file), batch jobs announce completion, Connect/Disconnect/Diagnose are on the connection's right-click menu, Enter and Ctrl/Cmd+Enter work in the record and script pages, and wording is plainer throughout.
- [FIX] The connection wizard refuses a save from a form opened before the connection last changed and shows the latest details; AI access and certificate choices made elsewhere are kept; Save recovers after a failed save and keeps edits typed since.
- [FIX] ADK project names with joining characters are accepted; the guides open as text when the Markdown preview is unavailable; the AGENTS.md writer follows Markdown when a quote or list ends an open code block.
- [FIX] Batch update confirmation and finished notices use the singular for one record or row; the desktop journeys follow the current batch, snapshot and trust messages.
- [FIX] After a session expires, concurrent requests share one new sign-in instead of signing in twice. The AGENTS.md guidance writer reads Markdown with a CommonMark parser (markdown-it, now bundled, with its licence notices).
- [FIX] A workspace trust notice can stay open while you run the command again.
- **For portals already published, regenerate and redeploy to get template 27.** A plain HTTP Data API address on another computer makes the portal show “temporarily unavailable.” Use HTTPS or set `FMWEB_ALLOW_INSECURE_DATA_API=1` on a private network. Each form accepts up to 60 new submissions per minute by default. Set `FMWEB_INTAKE_MAX_PER_MINUTE` to change the limit. Uploads ending in `.svg`, `.html`, or `.htm` are refused unless the form's accepted-file list names the extension. An upload waits up to 10 minutes for submission. When 50 files are waiting, new uploads are refused until some are submitted or expire; waiting files are never dropped. Published portals leave out the sample forms, sample home page, and developer notices. Testing on a real FileMaker Server on 2026-12-05 found that error 101 at the end of paging broke record lists and staff CSV exports. Both now finish, unknown records say “not found,” new submissions and staff edits show up in the list right away, and one-line fields stay on one line. The form reports refused submissions and keeps the answers editable. FileMaker account and server faults show that the portal is unavailable, and staff see a clear message if a record was deleted before they saved. Search stays visible after an empty result and offers “Show all.” Pages have titles, and list, record, and staff pages ask search engines to leave them out. Staff pages and staff-only record views cannot be framed. Regenerating keeps lockfiles, and Prepare for publishing stops if the portal data export was skipped.

### [INTERNAL]

- [INTERNAL] Add `npm run real:check -w extension` to check a real FileMaker Server using a test database. On 2026-12-05, the morning script passed 26 of 26 checks and the expanded script passed 28 of 28 later that day. A generated portal passed 26 of 26 HTTP checks against the same server. On 2026-12-06, the client passed 28 of 28; later template-27 portal runs passed 54 of 54 HTTP checks for an all-controls contact form, 7 of 7 for concealed fields and 34 of 34 for dates. These used one self-hosted FileMaker Server (version not recorded) and the Contacts test database, ran on the maintainer's computer rather than a public web host, and deleted all test records afterwards.

### [SECURITY]

- [SECURITY] Published portals (template 27): confirmation emails keep visitor text out of the subject and send at most three per address an hour; uploads are rate-limited, size-checked before reading, never drop waiting files and refuse more risky types; every page refuses framing and sends nosniff (HSTS when published over HTTPS); developer layout pages are hidden once published; staff record ids are checked; the host log names FileMaker's refusal code and next step.
- [SECURITY] Private web portal preview: a page on another site can no longer open the preview's live-reload connection, and one failed page no longer stops the whole preview.
- [SECURITY] Record ids that would change the request address are refused before anything is sent.
- [SECURITY] AI read consent is tied to the server, database and API paths, so it does not survive a connection being pointed elsewhere; the script approval dialog shows the record id.

## 1.11.0 (2026-12-05)

### [BREAKING]

- None.

### [FEATURE]

- An app can name one approved FileMaker script to run after each accepted submission, on the record just created. No request can name a script - the name lives in the saved app - and a script that fails leaves the record standing; the failure is not shown to the visitor.

- A form can ask for a file: the visitor attaches one and it goes to the FileMaker container field the form maps it to. The developer sets the largest size and the allowed types, and the server refuses anything else. A file is never on a public page - staff reach it through the staff area alone.

- A form can send a confirmation email to the address the visitor typed, with a subject and message of the developer's choosing. The record is saved first: a confirmation that cannot be sent leaves the record standing and says so, and a retried submit never writes a second record. The preview shows the message instead of sending it.

- The staff area gains a status board and a list beside the record it opens. Records group into columns by a field you choose and a card moves between them; the move carries the record's version, so a record changed underneath is refused instead of overwritten. There can be more than one staff account now, each named with its role - an account that can only view reads the records and changes nothing - and taking an account out of the host's setting and restarting the app removes it.

- A portal can show its records: a list page and one record's detail page, over the fields the form allows and only records matching the rule the form sets. The pages search, page and say when there is nothing to show; the developer chooses whether they are open to anyone with the link or to signed-in staff. The server shows nothing else - a visitor cannot ask for another field or another record.

- A form can have pages: the editor adds, renames, reorders and removes them and moves fields between them, the preview shows one page at a time and only moves on when the page is valid, and going back keeps every answer. A saved one-page form opens and saves exactly as before.

- A form field can appear only while another field equals a value: the editor sets the rule, the form hides the field and omits it from the submission, and the staff edit keeps what was stored.
- The staff session cookie is a random server-side token: sign-out revokes it, a restart clears every session, and a leaked cookie carries nothing to guess the password against. Repeated sign-in guesses are held off for a window.
- The CSV export carries every submission: it pages over the count the server reports up to a documented ceiling of ten thousand rows, and the file and the screen both say exactly what they carry.

- A deployed staff list shows the newest submissions the way the preview one does.

- The one-hour benchmark journey measures the path from connecting to a database to seeing a submission in the staff review: connect, map the form, publish, submit, sign in - with the elapsed time and the choices it takes recorded.
- The Build a Portal picker can prepare a portal for publishing: a deployment guide and environment contract for one Node.js runtime, and a portal that keeps working with VS Code closed through its own server-side account.

- The FM Web preview gains a signed-in staff review: list the form's submissions, edit one with the record version guarding the write, and export the list as CSV - over the fields the form maps, and nothing else.

- The generated TypeScript client can take a file back out of a container field: the download follows only a container link on the client's own server, refuses a redirect, and reports an invalid link as one to re-read.

- The Record Viewer can save the file a container field points at, to a folder you choose: the link is read from the record, and an invalid link says to re-read it instead of writing anything.

- The generated TypeScript client can put a file into a container field: the upload carries the record version when you give one, and picks one repetition of a repeating field.

### [FIX]

- Create FM Web App offers a layout's container fields (listed last, "for a file upload") and opens a chosen one as a file field. Before, the picker left containers out, so a file field could not be set up from FileMaker fields.
- Only a stored container field can take a file. A calculated or global container is no longer offered, and "Enable FileMaker saves" in the preview now accepts a form with a file field instead of calling it read-only.
- When a visitor's file could not be attached to the saved record, the form now says so. The local preview saves the record to FileMaker but does not upload files; a published portal does.
- Staff can save edits to a record whose form requires a file. Before, every staff save on such a form was refused, because staff never upload the file again.

- Build a Portal says to create the portal first, instead of a raw file-not-found error, when Preview, Export or Prepare for publishing runs before the portal exists.

- Apps saved by the release before this one keep opening. A step of the version 7 upgrade left them at the old version, and the editor and the portal both refused them with no way back.

- The staff list says when the submissions are too large to list, instead of calling them unavailable.

- The CSV export says "too large to transfer at once" when it is, instead of one message covering two different causes.

- The deployment guide names the proxy header that keeps the public Host intact, and a blip while reading the newest page no longer empties the staff list.

### [INTERNAL]

- The portal desktop journeys (J19 to J25) read the editor's own save confirmation, pick quick-pick rows without a hover covering them, read the preview's page marker through React's server-rendering comments, and report why a command failed.

### [SECURITY]

- The publish step refuses planted links at its folder and its files.

## 1.10.1 (2026-11-30)

### [BREAKING]

- None.

### [FEATURE]

- None.

### [FIX]

- None.

### [INTERNAL]

- None.

### [SECURITY]

- Clear old credentials before a connection is retargeted, so a failed credential save cannot send them to the new server or proxy.
- Limit the AI delete tool to a preview because the Data API cannot condition deletion on the record version approved by the user. Manual Delete Record remains available.

## 1.10.0 (2026-11-30)

### [BREAKING]

- None.

### [FEATURE]

- The generated TypeScript client's calls can now run a FileMaker script alongside them and read its result, and it can run one on its own.

- The generated TypeScript client can open and close its own session: sign in with the Data API's Basic account sign-in, and check the token when you need to.
- The generated TypeScript client's edit now takes the record's `modId`, so a write can refuse to overwrite a record that changed since it was read.

- Batch update now reads a file that is one record per line or a spreadsheet's semicolon-delimited columns, when you say so, and the import says which date order the server will read the dates in.

- The private preview now writes its launch link into the preview's own folder, so a run whose browser could not be opened - a CI runner, a remote session - can still reach the preview. The ready message says where to find it.

- The form editor can go back to the invented data: **Try sample fields** in the editor restores the starter's sample fields, so a developer who chose their own fields does not have to start over. The saved app stays unchanged until the replacement is saved.

- A script that needs longer than the shared request timeout can ask for its own deadline in the Script Runner. Type the seconds in **Timeout (seconds)**, from 1 to 600; that deadline applies to that run only, and the timeout message still says the change may already have been applied.

- Drafting a form from a prompt now reads three more ways of leaving a field out: a quantifier that counts the fields ("all of the fields but phone"), an exclusion that follows a comma ("include email, phone, excluded"), and an exclusion whose particle follows the field ("leaving phone out").

- The Command Palette now shows the everyday commands by default: the home's four journeys, the extension README's common commands and the walkthrough's steps. The other commands appear when **filemaker.advanced.powerUserMode** is on, and every one of them stays in the FileMaker home, where you can find it by name. Nothing was removed, and the default keyboard shortcuts work as before: `Ctrl+Alt+L` (`Cmd+Alt+L` on macOS) still opens Layout Mode in an FM Web project without the setting.

- The FileMaker home now has a **Find a command** box. It hides the commands that do not mention what you type, and the section they sit in when nothing is left in it, so the full list of commands is usable.

- Build a Portal now asks which starter the app is for, the same starters Create FM Web App offers, and its create, edit, preview, export and layout actions work on that app. It was fixed to the event registration starter, so a service inquiry, appointment request or application could not be built or resumed with it.

- The FileMaker home now names every command the extension contributes, so the advanced tools are one click away in the home as well as in the Command Palette. The home used to name 34 of the 82 commands, which left 22 of them reachable only from the palette.

- Create FM Web App offers three more starters — Service Inquiry, Appointment Request and Application — beside Event Registration and Feedback or Request Form. Each one is entirely synthetic, so it opens in the visual editor and previews with invented data without a FileMaker connection.

- Right-click a field in the FileMaker sidebar and choose **Copy Field Name** to put its exact FileMaker name on the clipboard, ready to paste into a request or a script.

- Right-click a layout in the FileMaker sidebar and choose **Copy Layout Name** to put its exact FileMaker name on the clipboard, ready to paste into a request or a script.

- The Script Runner suggests the scripts the server lists, so the exact script name can be picked instead of typed. The name that runs is still the one in the box.

- Start Here opens a FileMaker home with the four journeys — Build a Web App, Connect and Test, Browse Data and Help — and an Advanced Tools section for the rest. Each button runs the matching command.

- Create FM Web App starts with a starter: Event Registration or Feedback or Request Form. The starter names the saved app, so choosing the same one again reopens it. Sample fields come first, the wizard resumes by itself after you open a folder or add a first connection, and the sample receipt needs no credentials, code or JSON.

- Draft a form from a prompt using your existing FileMaker connection, then review suggested fields and preview in the visual editor.

- Event-registration forms can save real records to an explicitly confirmed FileMaker connection through the private extension bridge. Persistent submission tracking prevents automatic retries after an uncertain write; sample preview remains available.

- Create FM Web App is the main guided workflow: choose FileMaker or sample fields, customize an event-registration form without JSON, save and preview, then reopen it to continue editing. Existing commands remain available.

- Export app scaffold includes the saved portal definitions and source layouts, so generated apps use the same custom form as private preview. Changed exported data always asks before replacement.

- Build a Portal creates or resumes editable event-registration forms with exact mappings, labels, help, required fields and basic branding, then previews saved definitions privately with sample data.

- VSIX builds include the FM Web runtime and shared templates, enabling local app generation and preview without a repository checkout.

- Added a private event-registration sample that reuses FM Web fields, validates submissions on both sides and reports duplicate or uncertain outcomes without automatic write retries. It uses a synthetic adapter, not a FileMaker server.

### [FIX]

- Closing the Script Runner now stops a run that has not reached the server yet, and a run's own deadline covers its sign-in and the script together.

- A live registration's date now reaches FileMaker as the day the person entered. The form's year-month-day date is sent in FileMaker's month-first order, whatever date order the developer chose for the connection. A direct connection states that order in the request; a proxy connection uses it already.

- A timeout that happened under a script run's own deadline now names that deadline instead of the shared setting. A request that gives up waiting for a connection that is signing in no longer marks the connection unreachable, and it can now give up at its own deadline instead of waiting for a long run. The Script Runner names its Timeout field, and a script that may still be running, only when a script gave up.

- Align the Marketplace overview with the product page and the current ABD Enterprises consulting offer.

- A request that waits for a session is now ended by its own deadline, and says so: the message names the deadline that was in force, in the same words as the other timeout messages.

- Escape every slash in a run when the Query Builder produces literal Find criteria, and keep literal punctuation inside E2E report table cells.

- Dates can now be read and written in the order you choose. Set **filemaker.dateFormats** to `1` for the locale of the file the dates came from, or to `2` for ISO 8601. The default leaves it to the server, so the option is only sent when you ask for another one.

- Drafting a form from a prompt now reads an exclusion that follows the field it is about, so "include email, phone excluded" leaves phone out instead of suggesting it. "Everything but phone" now reads as the exclusion it is, the way "everything except phone" already did, and "leave out", "leaves out" and "left out" leave a field out too.

- A prompt that states the requirement at the end of a list of fields now marks every field of that list, so "Name and email are required" no longer leaves the first field optional.

- Drafting a form from a prompt now reads "Do not require phone" as a field of the form that is not required, the same as "not required phone". Before, the field was left out of the form and the request was not reported.

- The private preview's form talks about the submission you are making rather than about a registration, so a feedback or request form does not read as an event registration.

- The connection wizard refuses an account name that contains a colon, because the account name and the password travel together in the sign-in request and a colon would separate them. A colon in the password still works.

- The Record Viewer, the Record Editor and **Get Record by ID** now warn when a script that ran with the record reported an error. The record still loads, as it did before.

- The FileMaker sidebar now says why it could not load layouts, fields or value lists, instead of the same advice for every failure. The reason is the FileMaker error code and what it means, or the kind of connection failure.

- A field in the FileMaker sidebar now says what kind of field it is: calculation, summary, global or container. A calculation, a summary and a container are not written like an ordinary field, so a request that sets one is refused.

- Record editing and intake validation preserve long decimal values that would otherwise be rounded when converted to JavaScript numbers.

### [INTERNAL]

- Regenerated the nine Marketplace and user guide screenshots with 1.10.0 and invented data.

- The repository moved to SureForgeTech/sureforge-fm-data-api, and documentation links point to the new site.

- A desktop journey now covers the Command Palette's two sides: the everyday commands without the power-user setting, and the power-user commands with it.

- Align the Marketplace overview with the product page and the current ABD Enterprises consulting offer.
- The maintainer inventory now states the criterion for the commands visible on a fresh install: a command belongs there when the repository's own launcher offers it. Every one of the thirteen is named in the FileMaker home, and a unit test holds that.

- The desktop journeys now expect what the product does: the walkthrough's sixth step, the kind a field row carries, the reason an Explorer failure row names, and the script list the Script Runner asks for when it opens. The facts they rest on are held by a unit test, so a product change that moves one fails in a pull request.

- The first-portal journey now says where publishing lives: there is no publish command, the preview is private, and Export app scaffold hands the user the app's source to host themselves. The maintainer inventory records that the Claris Studio capability map was still unchecked, and what each of its rows would need.

- Webview tests and the offline theme audit remove script elements through the parsed DOM before using the fixture.

- The tag release step can be rerun: the release is published when the tag has none, and completed when it already exists, so a job that was cancelled after the release was published no longer fails with a duplicate-release error.

- The packaged-extension journey now expects the FM Web preview commands to be offered, because the VSIX carries the runtime template, and a test stages that template with the repository's own packaging script and checks that the extension finds it and publishes the preview availability.

- A script run that asks for its own deadline is no longer ended by a sign-in that started under the shared timeout: when another sign-in is in flight with a shorter deadline, the run signs in for itself instead. The proxy path takes the same deadline for its sign-in.

- The UI test harness counts only the decisions a user actually made: a command or an option that never ran is not counted, the harness's own housekeeping is not counted as a decision, and a journey that drives a second window records its choices in the same measurement.

- The UI test harness now measures every journey it runs: how long it took, and the deliberate choices on the way, are written to `measurements.json` and to the run's report. The maintainer inventory records what that measurement can and cannot cover for the path to a first sample receipt.

- The entry-point inventory and the failure-mode catalogue now say what the extension does. The inventory's palette counts, the home's coverage of every command and its search were corrected against the manifest, and the CA-file re-check is recorded as fixed. A test recomputes the sizes and counts the inventory states, so the document and the extension cannot drift apart.

- The loopback FileMaker mock can save a record and drop its reply, so registration tests verify that an uncertain write is not retried.

- Pull requests are now welcome with a DCO sign-off (`git commit -s`): the organization contributing guide says so, and a new `dco` workflow checks the sign-off on pull requests from outside contributors.
- The licence changes from MIT to Apache-2.0, with a NOTICE file. Releases published before this change keep the MIT licence they shipped with; only new releases carry Apache-2.0.
- Update `CODE_OF_CONDUCT.md` to the Contributor Covenant 2.1 text with the project-wide enforcement contact (contribute@sureforgetech.com).
- The copyright holder in both MIT `LICENSE` files and the extension's author are now SureForgeTech; the licence text is unchanged.
- Added shared intake-form contracts, exact FileMaker field mapping and browser/server validation for the upcoming local registration workflow.

- Routine small updates to the libraries the project builds on: axios 1.21.1, ESLint 10.15.0, playwright-core 1.65.1, and Next.js 16.4.6 for the web page generator. No behavior change is intended.

### [SECURITY]

- Changing a connection address clears old certificate exceptions and custom CA files. Saved credentials must be entered again when the gateway path, API path or database changes. Server addresses with query strings or fragments are refused, CA files are limited to 1 MB and cannot contain private keys, and pinned certificates with unreadable validity dates are refused unless explicitly accepted.
- Container fields in FM Web show images and links only from the connection’s own server. High-scale export asks before replacing an existing JSONL file after changing the selected extension. Script failure logs omit parameters and server response details. Projects cannot select performance mode or raise your connection retry limit.

- Certificate inspection now closes the discovery connection as soon as the certificate is read, cancelled, or times out. Connection diagnostics still verify trust in a separate handshake.

- Strengthened the in-memory identifier used to recognize unchanged credentials after a rejected sign-in. The identifier now uses a randomly salted password derivation function.

- AI context exports add a single literal .gitignore rule for the chosen filename. Paths containing line breaks are refused, and repeated exports do not duplicate rules for filenames ending in spaces.

- Generated file replacement now refuses hard-linked targets, including aliases added during confirmation, so replacing an export cannot change another linked file.

- Close four small gaps left from the security review: an edited server address now replaces a saved address that still carried a password (the old password is dropped, not kept on the old server); addresses in error notifications are shown as plain text that cannot be clicked; the FM Web preview checks the private session before Next's own development endpoints, hot reload included; and the preview installs with `npm ci` when the shipped template carries a lockfile.

## 1.9.0 (2026-11-13)

### [BREAKING]

- None.

### [FEATURE]

- Create Record can add new portal rows alongside the parent record on direct connections; proxy connections explain that portal-row creation is unavailable.

### [FIX]

- Batch exports keep the configured record cap even when the server returns too many rows.
- Generated app updates recognize the current dependency manifests while preserving edited files and previously shipped versions.
- Batch CSV export preserves Unicode line and paragraph separators without failing on newer VS Code versions.

### [INTERNAL]

- The mock Data API answers the `productInfo` and `databases` calls that Test Connection makes, so the documentation saying otherwise is corrected. A new first-run journey (test the connection, save the profile, connect, run the first query) runs against the mock on every pull request on Linux, and a test keeps the documentation in step with the mock.

### [SECURITY]

- Remove the vulnerable documentation matcher while preserving API documentation generation.
- Only record GET and find reads (including proxy `getRecord`/`findRecords`) renew their deadline after each 64 KiB; upload deadlines grow with body size, last at least the request timeout, and have a 30 minute ceiling; stalled transfers stop and trickling reads time out. The 30 minute transfer ceiling cannot be raised from settings.
- Batch update confirmation accepts saved server addresses that are not parseable URLs.
- Error notifications keep bracketed codes and file paths readable while breaking injected links.
- FM Web refreshes recognize the current shared container-link safety code without overwriting local edits.
- Suggested export filenames keep their original case and extension while removing unsafe path characters.
- Offline metadata cache folders ignore their own contents in Git; the `.gitignore` itself stays visible and can be committed; schema snapshots remain available to commit.
- Error messages stay short and on one line, escape display markup, and remain inside code fences in copied error reports.
- Environment comparison exports keep hostile names inside their Markdown table cells.
- Record Editor and Record Viewer only open container links on the selected connection’s server address.
- Export suggestions use safe filenames while keeping exact layout and saved-query names in exported data.
- Release packaging installs dependencies without running their install scripts.
- Hostile portal notes, numeric cells, certificate names and AI error text no longer cause excessive regex backtracking; exported portal notes bound names and require safe counts.
- Direct and proxy FileMaker requests enforce a 64 MiB response limit; other requests (scripts, writes, layout metadata, sign-in, sign-out and discovery) have the fixed base deadline from `filemaker.requestTimeoutMs` (default 15000 ms, maximum 120000 ms (2 minutes)).
- Batch updates refuse files above filemaker.batch.maxRecords and show escaped layout and profile names with the server host before execution.
- Generated client README files display layout and profile names as code so hostile names cannot load remote Markdown images or links.
- FM Web preview recognizes unchanged template files on Windows and shows relative file names with forward slashes.
- Editing a profile preserves its legacy server password until secure storage confirms it is saved; stalled storage no longer blocks profile changes indefinitely.
- Adding, editing or removing another profile preserves legacy server passwords until secure storage is available.
- Legacy offline schema caches without a recorded hash algorithm accept the configured algorithm and still reject altered content.
- Migrating a password from a saved server address preserves a password saved during the migration.
- Trust Server Certificate and Set AI Access are unavailable in offline mode, like other write actions.
- Batch dry runs remain available when writes are disabled or offline mode is on; offline previews do not contact the server. Dry runs still require `filemaker.features.batch.enabled` and a trusted folder.
- Offline schema caches keep working after the hash algorithm setting changes, while altered content is still rejected.
- Removing credentials from saved server addresses preserves profiles added or edited during the migration.
- Saved server addresses keep their password for a later migration attempt if secure password storage fails.
- Batch updates respect the record editing switch and enterprise record and write policies.
- Running batch jobs stop with a clear reason when offline mode or policy blocks further work.
- Trusting a server certificate respects locked profiles and enterprise write policy.
- Changing a connection's AI access respects enterprise write policy.
- Untrusted workspaces cannot apply enterprise policy from filemaker.config.json.
- Offline schema metadata is ignored in untrusted workspaces and checked against its stored hash before use.
- Environment comparison and layout comparison refuse untrusted workspaces.
- Snippet authorization defaults, schema hash algorithms and bridge request limits can only be set in User settings.
- Record editing, creation and container uploads respect the enterprise write switch; open Record Editor and Script Runner panels recheck policy before writes. Write AI Context respects filemaker.features.ai.enabled, enterprise AI policy and offline mode, independently of the language-model tools switch.
- Saved server addresses lose embedded credentials, preserving an existing saved password and asking you to confirm it. Test Connection keeps temporary credentials in memory, and removing a profile attempts to close its server session before clearing secrets.
- Logs mask more token formats, and Connect warns once per profile each session when a remote connection uses unencrypted HTTP.
- FM Web preview cleans up private files after Windows stop failures and can start again after a preview exits.
- FM Web preview keeps old temporary folders while their owning VS Code process is still running in another window.
- FM Web preview warns and skips layouts with edited or linked generated files while starting the remaining layouts.
- FM Web preview leaves dependency and build folders out of inspection and regeneration, and checks file sizes before reading contents.
- FM Web preview hides the Windows console for dependency installation and the development server.
- AI approval dialogs show hidden Unicode characters as visible escapes, preserving supplementary characters exactly so the proposed names and values remain distinguishable.
- FM Web preview leaves workspace npm configuration and edited or added runtime files untouched, lists ignored runtime files, and runs a clean private template copy with install scripts disabled and empty npm config files. Deleting runtime files requires named confirmation in the explicit generation command.
- FM Web preview finds Node.js and npm on Windows without a shell and stops the whole preview process tree before removing its private files.
- FM Web preview recognizes its own comment-only env file after a VS Code restart without reporting it as unexpected.
- FM Web preview preserves proxy settings and extra CA certificates for installs on enterprise networks while continuing to exclude npm and Node injection settings.
- FM Web preview waits for private-file cleanup on shutdown with a time limit. Old marked temporary preview folders are removed only when older than one day and their owning extension-host process no longer exists (checked by process id).
- Layout Mode and preview script confirmations visibly escape hidden characters, show parameter lengths, and refuse values too long to show in full. Layout Mode shows the layout that will actually run.
- Plugin consent visibly escapes filenames containing newlines or hidden characters; approval hashes still use the original names and bytes.
- FM Web preview keeps the bridge token on the server. A single-use launch link grants a private session cookie; application requests reaching the preview proxy without it or with the wrong Host are refused. Next development endpoints, including HMR, are outside this cookie gate.
- FM Web preview listens only on 127.0.0.1:3000, and the bridge refuses missing origins and origins outside that preview port.
- FM Web preview script buttons ask for confirmation in VS Code with the exact script, escaped parameter and connection host. Oversized confirmation values are refused, and repeated prompts are throttled.
- Cancelling FM Web preview startup stops the bridge and removes its saved address and token without removing unrelated env settings.
- FM Web layout URL actions refuse schemes other than HTTP and HTTPS. Script and layout names and script parameters reach the preview bridge unchanged.
- Patch vulnerable glob matching in publishing and compatible development tools.

## 1.8.0 (2026-11-02)

### [BREAKING]

- None.

### [FEATURE]

- The Query Builder remembers the selected connection, layout, find request, editor tab and result view, so reopening the panel after a window reload restores the work in progress instead of an empty form.
- The Query Builder shows a Cancel button while a query is running; pressing it aborts the request in flight and the panel reports the query as cancelled.
- Error toasts can reconnect to the server in one click after a sign-in failure and open the matching troubleshooting page from the toast; more errors now carry that link, including no free sessions, too many sign-in attempts, HTTP 403/404, certificate problems and connection failures.
- Five commands gain default keyboard shortcuts: Open Query Builder `Ctrl+Alt+Q`, Open Record Viewer `Ctrl+Alt+V`, Open Script Runner `Ctrl+Alt+E`, Show Request History `Ctrl+Alt+H` and Open FM Web Layout Mode `Ctrl+Alt+L` (each `Cmd+Alt` on macOS except Show Request History, which stays `Ctrl+Alt+H` to avoid the system's Hide Others shortcut); rebind or clear them in Keyboard Shortcuts as before.
- The Connection wizard's certificate section has a Browse button that opens the system file picker for a custom CA bundle (PEM, CRT or CER), instead of typing the path by hand.

### [FIX]

- Record Editor Save no longer stays at “Saving…” when VS Code restarts the extension after workspace trust is withdrawn; the panel explains how to reopen and warns the user to check the record before retrying.
- The Query Builder keeps the previous results available to export when a later search is canceled.
- FM Web displays, validates and saves a repeated field under its lowest available repetition key when `Name(1)` is absent.
- The Query Builder can cancel a search while it is still loading its connection profile, and closing the panel stops that search.
- The Query Builder now restores the page size and offset after a window reload for the same connection and layout; host saved-query values take precedence.
- Canceling Browse for a CA certificate keeps the previously selected file path.
- The Query Builder results table sizes its Open column to fit both actions, so View and Edit are both visible and clickable instead of clipping Edit to "View ...".
- The Query Builder clears restored criteria and sort rows when the layout they were written for is no longer among the profile's layouts, so a saved find is never shown or run against another layout.
- A failure to save the optional offline schema cache no longer fails a layout schema that the server returned; it is logged as a warning instead.
- Script parameters sent through the FM Web bridge keep their spaces, line breaks and empty value exactly as written.
- Log lines that include an error now show the error's name, message and code instead of an empty `{}`, with secrets still hidden.
- A layout named `FileMaker` no longer produces a generated TypeScript client with two `FileMakerRecord` types. Layout names that differ only by letter case, such as `Sales` and `sales`, now get separate generated type files, with short hashes added where needed, so the files no longer swap places when the server lists layouts in a different order. This applies to Generate Types for Layout as well as Generate Types for All Layouts: a single layout is named from the server's layout list when it can be read, and from the files already in the folder when it cannot, so a cached layout still generates. After a layout has been chosen, offline generation uses cached metadata without requesting the server's layout list or attempting sign-in. The Command Palette layout picker and Generate Types for All Layouts still request a server layout list. A generated file that belongs to a different layout is never replaced, and a layout keeps updating the file it already owns, including a numbered one (such as `Sales-1a2b3c4d-1.ts`) given out by an earlier run, even when numbers in between are missing. Newly generated files carry a `Layout SHA-256` line that identifies the layout without printing its name; older files are only recognised when their `Layout:` line shows the name unambiguously, and any other generated file is left untouched. Delete any old `Sales.ts`-style file left by an earlier build.
- A restored Query Builder tab now uses the current extension folder and script settings instead of the ones saved before the window reload.
- The Record Editor shows fields in the same order as your layout, with the right kind of box for each field. The Viewer, find form and FM Web use the same field rules, and Copy no longer covers record values. A container shows its image and, when that image cannot be shown, its address. A repeated field now appears in FM Web. A required repeated field no longer stops a save, and a repeated column in a portal shows its value.
- Website tables scroll on small screens, documentation links stay on the website, and repeated documentation links are removed.
- Generated FM Web apps can run their own tests and refresh untouched older shared files. Missing field details, stopped previews and save errors have clearer messages; date hints appear while editing and saved messages clear when browsing.
- Layout Mode buttons keep their text readable when pointed at or selected with the keyboard. Effective Settings lines up with other screens and keeps its settings buttons on one line. Disclosure controls and separate tabs use the same size and rounded corners as other controls.
- The generated FM Web page opens again, no longer stretches sideways, and can edit and save records.
- All screens now share the same fonts, buttons, messages and read-only look.
- Read-only values stay easy to read, empty messages remain available to screen readers, and headings, panels and control sizes match across screens. Schema Diff opens with **Show only changes** ticked; clear it to see unchanged fields.
- Panels no longer sit empty when the extension cannot finish a request. The Record Viewer, Record Editor, Query Builder, Script Runner, Connection Wizard, Layout Mode and Schema Diff now say what went wrong instead of waiting forever, and the reason is written to the output channel.
- Sign-in errors now say what to do: FileMaker error 212 explains both possible causes — a mistyped password or a privilege set missing the `fmrest` extended privilege, with the exact FileMaker Pro path — and the error report now shows the matching Troubleshooting link for errors 212 and 9. Other FileMaker codes keep their existing message.

### [INTERNAL]

- Platform-check failures now fail the required merge check, and strict UI release tests fail when their prerequisites are unavailable.
- Tag builds now also publish the VSIX to Open VS X (open-vsx.org), in its own `publish-ovsx` job that runs after the Marketplace publish and fails closed when the `OVSX_PAT` secret is missing, so no GitHub release is cut unless both stores accepted the build. Cursor and Windsurf users get a one-click install once the namespace and token are set up (#265). The job needs a second approval of the `marketplace` deployment in the same run.
- The Marketplace listing README now has a Security & Trust section right after the product tour: credentials stay in the OS keychain, nothing is collected or sent to the authors, an untrusted folder stays read only, and the security policy is one link away.
- A privacy policy at the repository root (PRIVACY.md) now says what the extension stores locally, what never leaves your machine, the proxy-mode exception, which third parties are reached, the GDPR/CCPA stance, and where to send privacy questions; the documentation table, the Marketplace listing and the User Guide all link to it.
- The Marketplace README now opens the product tour with a Query Builder hero screenshot of the Contacts layout: field pickers, a populated find request and the found rows.
- The Marketplace README now shows a GIF of the connection flow: add a connection profile, connect, and open the Query Builder.
- The unit tests no longer pass an IP address as a TLS server name, which Node 22 warns about and Node 26 rejects.
- The real VS Code proxy-patch TLS test now skips, with the reason logged, when a plain TCP connection to this machine's own LAN address cannot be opened. Once TCP connects, every certificate, pin and sign-in failure still fails the test.
- The user guide, upgrade notes and a changelog by version are now on the project's website.
- The monthly secret rotation reminder now reads the rotation calendar in docs/SECRETS.md and files a reminder issue about 30 days before a tracked credential is due; a manual dry run prints what it would file. A row that cannot be read, or a name that appears twice in the calendar, is reported and fails the run instead of silently hiding a rotation.
- The shared package, the Layout Mode app and the FM Web preview template now take part in the repository's lint and coverage gates, so a change in any of them is checked like the extension's own code. The repository's own lint tooling stays in the repository: a generated FM Web app runs its own tests and does not lint itself. An app you generated earlier is recognised as a version this repository shipped, so the new test settings reach it instead of a warning about a file you did not touch. The README and docs/CI.md say how the workspaces are checked.
- The Marketplace listing description and the README lead now open with one sentence: connect to any FileMaker Data API server, run queries, browse schema, edit records and export results without leaving VS Code.
- The Marketplace listing README now shows the version, last-commit and MIT-license badges under its title.

### [SECURITY]

- Open Generated Types Folder refuses output paths that pass through a symlink outside the workspace.
- Schema snapshots and the offline metadata cache refuse to read, write or delete through a symlink under `.vscode/filemaker`, so a cloned repository cannot point them at files outside the workspace.
- Saved connection secrets are decrypted with a fixed 16-byte tag check, so a shortened or tampered tag is refused instead of being misread. Secrets saved earlier keep working. No known exploit.
- The extension's panels now ignore messages that do not come from VS Code itself, so a stray or badly formed message is dropped before it can act. No known exploit.
- Files written for generated pages, type generation and AI context now stay inside their folder: a path that tries to escape is refused instead of written. No known exploit.
- The dependency trees used to build and release the extension no longer carry a known high-severity advisory: `@azure/msal-node` is updated past CVE-2026-109461 in the workspace lockfile and in the separate lockfile the Marketplace and Open VS X publish jobs install from, and `body-parser` is updated past GHSA-27r3-jxmh-p828. All of them are used by the build and publish tooling rather than by the shipped extension, and none of them is in the published VSIX. No known exploit.
- Security: the web page generator now uses Next.js 16.4.2, which fixes three published problems in Next.js (an image-handling flaw and a flaw in the `use cache` feature that could each run code, and a denial-of-service flaw). The extension itself did not use the affected parts, but apps you generated earlier keep their old version: run `npm install next@16.4.2` in `.fmweb/generated/runtime-next` to update them.
- Security: `zod` is updated to 4.6.7, which fixes a published security advisory in zod 4.6.5 (the version 1.7.0 shipped): validating a very large array without a length limit could use all available memory. No behavior change.

## 1.7.0 (2026-10-22)

Minor release: no data migration, and no command or setting was removed. User-facing notes: `extension/CHANGELOG.md` and `extension/UPGRADE.md`. Entries for 1.6.0 were removed from this ledger; user-facing notes remain in `extension/CHANGELOG.md` under 1.6.0, and the full ledger is in git history through 5bd5dc8.

### [BREAKING]

- None.

### [FEATURE]

- Add Cancel Job in the Command Palette, running job menu and jobs status menu, with Copy failures in job details.

- Add Diagnose Connection: check the server address, network, certificate and Data API without signing in, explain likely fixes, and copy a report with the address hidden if wanted.
- Add FileMaker: Test My Server to check a connection safely and make a report without passwords, with separately confirmed scratch-record and script tests.

### [FIX]

- Offer **List records instead** for an empty Query Builder search, using the selected layout, page size, starting record and sort only after you choose it.
- Show a clear error when a saved queries file is not valid JSON or does not contain a list of saved queries; leave existing queries alone.
- Keep **Cancel Job** and **Show Jobs** available in the Command Palette with power-user mode switched off.

- Confirm uncertain batch writes using number formats only for number fields; keep text exact apart from line endings. Keep layout and script names exact in preview requests. Correct the Create Record field-loading guidance and avoid doubled punctuation in its defensive error message.

- Let Create Record recover from a failed field lookup; keep later real edits after skipped-only rows, ignore spaces around JSON record IDs and versions, and recognize matching retry results despite number, space or line-ending differences. Cancelling stops further record checks.
- Handle repeating read-only fields in imports, Record Editor saves and AI writes; check uncertain batch retries, skip duplicate record rows, and keep skipped values out of dry-run previews.
- Protect batch updates with the exported record version, skip records changed since export, and ask before overwriting newer changes or using files without versions. Dry runs report how many rows can be checked.
- Keep calculation, summary and container fields read-only in the Record Editor, explain global fields, and skip calculation and summary import columns with clear warnings.
- Clarify in the package description and getting-started pages that FileMaker Server is supported and FileMaker Cloud sign-in with a Claris ID is not supported yet.
- Allow generated files in a workspace opened through a symbolic link, refuse linked output folders before creating files, and show generation refusals clearly.
- Let requests continue as soon as a renewed session is ready, while closing the previous session in the background.
- Use stored text fields for long script parameters and distinguish empty text from an empty layout, with clearer messages when a script did not run.
- Keep all batch counts in recent jobs while limiting each saved record list to 1,000 entries; full lists remain available during the session. Cancelled exports say no file was written.
- Keep portal counts with the correct record and allow retrying Load more after an error.
- Give certificate date advice that matches the failure and put Data API failures before advice about older certificate settings.
- Name repeating fields that become empty after removing NUL characters.

- Ask before replacing unrelated generated files, start the client chooser in a generated folder, and protect AI context and FM Web page output.
- Show successful and failed batch rows separately, retain failure codes and partial results, and list each job once.
- Clear trusted certificates when the wizard address changes, offer a visible Save anyway choice, and show when a saved password can be kept.
- Clear old query and script results after failures and prevent repeated clicks from starting duplicate requests or dialogs.
- Keep narrow Query Builder controls inside the panel, remove repeated server facts and AI field names, and report missing portal rows honestly.
- Place added Layout Mode fields below existing objects and load the record automatically when Edit Record by ID supplies an ID. Correct the guide to say container URLs are shown as text.

- Diagnose Connection now shows the full matching certificate fingerprint, explains older certificate settings and missing intermediates, and gives advice that matches the current proxy handling. Server path prefixes work, report lines are easier to read, and hiding the address also hides the port.

- Long script parameters use a wildcard find on the first text field instead of an empty find. No-match finds and responses without a script status cannot report a successful script run.
- Test My Server now reads a record without an empty search, and empty searches show clear next steps. Cancelled batch updates wait for pending edits and keep a list of changed, failed and untouched records. Cancelling one request no longer cancels another request's sign-in, and renewed connections close their old sessions.
- Preserve text and record IDs when moving data through CSV and the Record Editor; show incomplete portal rows with Load more, keep existing exports safe on failure or cancellation, and offer CSV for Excel.

- Generated types now use the real field type and repeating field names. Generated clients handle empty finds and explain server errors. Special names stay intact; timeouts, paging and error messages give clearer next steps.

- Trusted certificates (trusted by fingerprint) and older allow-self-signed profiles now work without changing a VS Code setting, so a server with FileMaker's default certificate can be trusted and used. A changed trusted certificate is refused before any credentials are sent; a trusted-fingerprint connection that would need a proxy is refused with advice. Custom CA file profiles are unchanged: they keep going through a proxy as before. An older allow-self-signed profile goes direct unless an environment proxy applies; that route is unchanged.
- Warn before NUL characters can lose text in record edits and creation, refuse affected batch rows and AI writes, and generate valid types when a layout lists a field twice. Record the real-server findings and the remaining gap for creating portal rows.
- Require the same confirmation before deleting saved queries from Manage, and show handled errors when saved-query commands, comparison report exports or snapshot lookups fail.

- Webviews and Layout Mode controls now follow light, dark and high-contrast editor themes, with readable fields, messages and schema differences.
- Refresh unedited FM Web pages generated by version 1.0.0, while keeping edited files and symbolic links untouched.
- Report malformed AI hidden-field settings consistently in AI tools, Write AI Context and the AI status bar, without changing which fields are hidden.

### [INTERNAL]

- Maintenance: remove duplicate Cancel buttons from generated-file, NUL-character and AI-context dialogs; closing a dialog leaves files and records alone.
- Maintenance: identify an unreachable proxy in connection errors and clarify how older self-signed connections use environment proxies.
- Maintenance: include the CSV portal note column only when related rows are missing, count repeated fields once in Test My Server, and name repeated fields in Layout Inspector.
- Maintenance: show the request options used by public client methods in the API reference.

- Split the connection wizard into smaller host-side parts for easier maintenance, keeping its screens, checks and messages the same.
- Split AI tool code into smaller parts, keeping the same approvals, safety checks and results; test spaces around preview record IDs and exact layout and script names.
- Maintenance: split the Query Builder host code into smaller parts, check that rejected sessions stop after one retry and uploads keep the record version, and keep connection helpers out of the API pages.

- Maintenance/quality: add behavior tests for the largest coverage gaps and raise the minimum test coverage.
- Maintenance: split the FileMaker connection code into smaller parts, keeping the same requests and messages.

- Extract AI approval text and server-address scrubbing into pure helpers, with tests that preserve the existing text and results.
- Speed up theme guard tests by reusing stylesheet parsing, color measurements and the audit document, reducing Windows timeout risk without changing color checks.
- Test the external AI bridge directly without changing its protocol, and make MCP tests wait for events instead of fixed delays.
- Test saved-query, batch, schema snapshot, type generation, enterprise and activation flows without opening VS Code, and record existing gaps in confirmations and error handling.

- Share name validation, HTML escaping and the copied-request auth default reader, keeping existing messages, output and setting scopes.
- Refresh non-certificate failure-mode documentation against current code, check its file references, and clarify the upgrade guide’s AI switch behavior. Keep webview asset tests out of the build folder, and test Record Viewer failures, stale loads and its older fallback layout.
- Run designer and runtime tests in CI, lint browser scripts, check mock API compatibility and packaged bundles, and tighten the VSIX size and coverage budgets. Cancel superseded pull request runs, share the verified GitHub CLI setup, and remove an obsolete dependency ignore.
- Make command-context tests wait for completion, test process lookups without repeatedly starting PowerShell, and keep one real-process check with a longer timeout. Remove unused designer test tooling, align the zod version range, explain the TypeScript test alias, and add a complete command reference with a coverage check.
- Remove unused snippet and helper code, keep documented utilities and command handlers, and check for unused locals and parameters during typecheck.
- Add a support page with help channels and safe bug-report guidance, remove the unused `shx` development dependency (build and package scripts already use Node), and align workspace `@types/node` declarations with the supported Node 22 runtime.

### [SECURITY]

- Hide plain-text API keys and FileMaker access-token headers in error messages.

- Harden error messages by masking credentials and tokens before they reach notifications or other normalized-message displays; normal FileMaker messages stay unchanged. No known exploit.

- Updated `follow-redirects` (inside `axios`) from 1.16.0 to 1.16.1 for two advisories about credential headers surviving a redirect; the extension refuses every redirect (`maxRedirects: 0`), so the fixed paths were not reachable, and the production audit is clean again.
