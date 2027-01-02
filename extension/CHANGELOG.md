# Changelog

## Unreleased

- **The Script Runner keeps the layout you had chosen.** Picking another connection in the Script Runner no longer drops the layout the box showed: the new connection keeps it when it has a layout of that name, and only falls back to one of its own when it does not. A run goes out against the layout the box shows, the way it did before.
- **A generated client keeps the same names when the layouts are picked in another order.** Two layouts whose names differ only in case used to swap their type and method names when they were picked in the other order, so a generated method could point at the other layout. The names now follow the layout names, not the order they were ticked in.
- **"Skip existing" no longer leaves a client that cannot compile.** When you answer **Skip existing** and the generated types file is one of the files that are kept, the client that imports it is left alone too, and the command says so, instead of writing a client that imports names the types file does not have.
- **A profile template can no longer point the request path somewhere you cannot correct.** A workspace template that sets an API base path or an API version path that is not a plain relative path is refused with a warning, instead of locking a request path the wizard cannot show you.
- **The 1.17.0 notes say that staff sign-in by code needs the ZIP deployment.** The code is sent by mail and **Publish Your Portal** sends no mail settings to the server, so the upgrade notes, the user guide and the publishing guide now say so.
- [INTERNAL] The staff sign-in code mail test waits for the message body at the stub relay instead of the DATA command count, so a slow machine can no longer make it read the code before the body arrives. No behaviour of the portal or the extension changes.

## 1.17.0

_Release notes prepared 2027-01-01._

[Upgrading to 1.17.0](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md#upgrading-from-1160-to-1170)

A customer portal with sign-in by emailed code, signatures on forms, and record pages you can turn read-only. To get the portal changes in a portal you already made, run **Prepare for publishing** again, then publish it (runtime template 48).

- **Customers can sign in to see their own records.** Choose customer access and an email field in the form editor. Customers sign in with a one-time code sent to that address. An address that asks for more codes than the hour allows is told to wait and is given no code, so no code that could never be used is handed out, and the answer is the same for every address, registered or not. Publish with the ZIP and set up email on your host.
- **Customer Portal template.** Pick it in **Choose a Template** to start with customer sign-in already set up. Customers send a request, then sign in to see only their own. Try it with sample data first.
- **Changing a saved form's fields is safer.** Record pages, customer sign-in, rules and staff views stay with the same FileMaker field, even when fields are added or reordered. If one of them needs a field you left out, you see what will be turned off first.
- **Pages that only show records.** In the form editor, **Adding and changing records** can turn the public form off. Staff can still change the records, or nobody can. Use it for jobs, invoices and other records your FileMaker file makes. The server refuses what you turn off as well, not just the page, and `DEPLOY.md` says which rights the FileMaker account does not need.
- **Better sign-in pages.** Customer and staff sign-in now have one clear card with full-size boxes, in your form's own colors and with your organization's name for customers.
- **Signatures.** A form can ask for a signature. Visitors draw with a finger, pen or mouse, or type their name, and it is saved as a picture in a FileMaker container field. Signed-in staff see it on the record. Start with the new **Signed Form** template, or set a container field's input type to **Signature**.
- **Staff can sign in with a one-time code.** Give a named account an address in `FMWEB_STAFF_EMAILS` and set `FMWEB_STAFF_EMAIL_SIGNIN` to `1`; the mail settings have to be there as well. The staff page then offers **Send me a code**. The code is good for ten minutes, works once, and only a digest of it is kept. The answer to a request is the same for every address, and the password sign-in keeps working exactly as before.
- **A dashboard total that is too large to be a number is reported as unavailable.** A staff dashboard whose amounts do not add up to a number now says the dashboard is unavailable, the way the preview already did, instead of showing a total that arrives empty.
- **An upload that carries two files is refused.** The portal no longer takes the first file and drops the second; it says that one file is expected. Only the part named `file` is the upload, the way it always was, so a file that arrives under another name is refused too.
- **A script run never names the record of another layout.** The Script Runner keeps a record ID with the connection and the layout it was typed for. It is forgotten when the panel moves to another layout or another connection, and a run carries it only while it still belongs to the layout and the connection on screen, so nothing goes out while the layouts of a new connection are still loading. A record ID typed before the layouts arrive is kept and used with the layout the panel settles on, and it stays when the panel is opened again for the same connection and layout. Type the record ID again for another layout.
- **Generating snippets leaves a snippet file that holds a list alone.** A VS Code snippet file can be a list of snippets. The generated snippets cannot be added to a list, so the file is left as it is and the command says so, instead of writing a file that has lost the generated snippets and no longer parses as a snippet file.
- **Staff record deletion was never offered, and a hand-made delete is refused.** No version of the portal ever deleted staff records; the staff screens have no delete control. The hosted staff route now answers a hand-made delete request with 403 — refused before any FileMaker call — instead of the 400 it answered before, and the refusal holds even on a host that sets `FMWEB_STAFF_DELETE_ENABLED=1`, until an atomic compare-and-delete is validated.
- **A portal published from an older template refuses a hand-made staff delete too.** The runtime template moves to 48, so the changed files are refreshed in a portal that was published earlier and a hand-made staff delete is answered with 403 instead of 400. A file you edited is left alone and reported.
- **Adding a page never leaves a page without a field.** The new page starts with the form's last field, and a page that would be left empty takes the last field of the page before it, so the form still saves and the questions keep their order. A form whose every page holds one field gets no new page, and the editor says why.
- **A new page gets an identifier of its own.** Adding a page to a form that already has one - after a page was removed, or after a saved form is opened again - gives the new page an identifier no other page uses, so the form still saves.
- **A form that shared a page identifier still saves.** A form saved with two pages sharing an identifier opens and saves again, even when fewer fields name that identifier than pages share it: the page that keeps the identifier keeps the field that named it, and a page that cannot keep a field of its own is shown as the page it shared the identifier with. No field of the form is lost.
- **The test record for 1.16.0 now says what was tested on a real FileMaker Server.** Release 1.16.0 was tried on a real server, recorded on December 27, 2026: 27 of 27 client checks and 14 of 14 publishing steps. The new VS Code screens were not tried there. The Compatibility page has the details and a link to the run record.
- **The guidance for coding agents stays in step with Claris's ADK documentation.** The web portal guidance that **FileMaker: Add Web Portal Guidance for AI Agents** writes to `AGENTS.md` now separates the two ADK connections: schema, script and layout work runs through the headless `filemaker` CLI with a [Full Access] account, while script execution, SQL, Data API calls and Web Viewer deployments run through FileMaker Pro's Agent Access (port 19080, or the port in `FM_DEV_SERVER_PORT`). It also adds the error 303 schema-lock note, the FileMaker Cloud local-copy workflow and `adk doctor`.
- A staff account that may only read no longer sees a **Save** button on a record.
- A published form no longer waits for the mail server to say goodbye after it has accepted an email.
- **Two staff accounts may not share one address.** The portal refuses to run with such a setting and says why, rather than picking one of the two accounts and leaving the other unable to sign in. Give every account its own address in `FMWEB_STAFF_EMAILS`. This holds as soon as the addresses are filled in, and it holds while the sign-in by code is off.
- **A mistyped sign-in code can be corrected.** After a wrong code the staff page keeps the code field, the address and the error, so the code can be typed again and no new mail is asked for. A new code is always one button away, and the page says so when the code cannot be used any more.
- **A slow mail relay cannot deliver a code that is no longer good.** When the mail takes longer than its own limit, the connection to the relay is closed and the code is dropped, so no mail with a dead code goes out.
- **The counters of sign-in by code are bounded.** Each counter holds at most ten thousand addresses and forgets the old ones on its own, so a flood of addresses cannot grow the server without end. A counter that is still running is never forgotten to make room for another one, so a flood cannot push out the counter of the address it is attacking. The password sign-in keeps working while the counters are full.
- On a form with several pages, **Submit another** starts again on the first page, and file boxes no longer show the last person's file name.
- **Disconnecting during a sign-in really disconnects.** A sign-in that was still running when you disconnect no longer signs the connection back in, and a sign-in that is between its check and the token it stores, or a session renewal that is still running, does not sign the connection back in either.
- **An expired session is signed in again for real.** A request the server refused because the session had expired signs in again instead of trying the same refused session once more.
- **Paging values the server refuses never reach it.** Saved queries and the local bridge drop or report a limit or offset below 1, which the FileMaker Data API refuses, instead of failing the run.
- **Saved queries from before are repaired.** A saved query that still holds a limit or offset the Data API refuses is cleaned when the extension starts, so it no longer fails every run.
- **A disconnect is not a failed sign-in.** The status bar no longer says "sign-in failed" after you disconnect while a sign-in was still running.
- **A disconnect closes the session it stopped.** The sign-in that was still running when you disconnected had opened a session on the server. That session is closed now, so the server does not count it against your session limit.
- **One renewal for the requests that share one.** When several requests wait for a sign-in that fails, they now share a single renewal between them, instead of each signing in again and leaving a session open on the server.

## 1.16.0

_Release notes prepared 2026-12-26._

[Upgrading to 1.16.0](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md#upgrading-from-1151-to-1160)

A month calendar for staff, a checklist for the FileMaker account your portal uses, and safer forms. To get the portal changes in a portal you already made, run **Prepare for publishing** again, then publish it (runtime template 46).

- **Staff can see records on a month calendar.** In the form editor's **Staff calendar** settings, pick a label field, a start Date field and, if you want, an end Date field. Staff see the month and a matching list, starting with the current month. Staff who can edit may move an event one day earlier or later. A move writes only the dates, and it is refused when someone else changed them first.
- **A checklist for the FileMaker account your portal needs.** **Prepare for publishing** adds it to `DEPLOY.md`: the layouts, related tables and scripts your forms use, and whether edit rights are needed. It also warns when the account can see layouts or scripts none of your saved forms use. It cannot tell what the account may do with the records it sees, and says so.
- **A form can leave an answer out of FileMaker.** Tick **Leave out of the write** on a text field. The answer is checked, then dropped, so it is not saved in the record or sent in the confirmation email. A required field cannot be left out.
- **An open form says when you published a new version.** It offers a **Refresh** and keeps the typed answers on the page until the visitor decides. The browser warns before a refresh or a closed tab would lose them.
- **Forms with several pages check each page on the server** before the visitor moves on. Nothing is saved until the form is sent.
- **Your template field matches stay when a connection is renamed.** Renaming or changing another connection no longer starts the matching page again.
- **A guide to portal security.** [Security and credentials](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/PORTAL_SECURITY.md) says where the FileMaker account and staff passwords are kept, what a portal stores and sends, and how to change a password.
- Updated the bundled network library to a version without its known security problems.

## 1.15.1

_Release notes prepared 2026-12-24._

[Upgrading to 1.15.1](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md#upgrading-from-1150-to-1151)

Fixes for sample submissions, publishing again and connection names, and a way to create a server from the publish page. These were finished after 1.15.0 was built.

- **Create a server on DigitalOcean from the publish page.** Choose **New server on DigitalOcean**, see DigitalOcean's current prices and agree to one. The extension creates the server in your account, installs Docker and fills in the publish form. Your access token is not saved. Tested with a stand-in for DigitalOcean, not yet with a live account.
- **A sample submission appears on the public list right away.** The page and the form kept separate lists, so a record submitted in the preview was missing there. On a published portal the list now also refreshes at once instead of after up to 30 seconds. To get this in a portal you already made, run **Prepare for publishing** again, then publish it (runtime template 42).
- A third server with the same FileMaker file gets its own connection name.
- After a first publish, or one with a changed sign-in, that is online but was not recorded, **Try again** prepares a new version instead of refusing.

## 1.15.0

_Release notes prepared 2026-12-23._

[Upgrading to 1.15.0](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md#upgrading-from-1140-to-1150)

Connect to FileMaker, choose a template and publish a web portal, from one screen to the next. This release also contains everything listed under 1.14.0, which was not published to the Marketplace.

- **Moving from Claris Studio?** Claris says Studio is discontinued on March 15, 2027. [Moving from Claris Studio](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/MOVING_FROM_CLARIS_STUDIO.md) says what you can rebuild on your own FileMaker file, what you cannot, and the steps.

- **Choose a template from pictures and match it to your fields.** Run **Choose a Template** to see all twelve. Pick one and a layout, and the extension suggests a FileMaker field for each question. Check the matches, select **Create my form**, and the form keeps the template's questions, steps, public pages and staff views. The connection screen leads here after you connect. Record pages over your own layout start for signed-in staff only, until you choose to let visitors see them.
- **Two new templates.** **Project Tracker** has a public status page, a dashboard of budgets by status and a timeline for staff. **Directory** is a searchable list of people with a page for each one.
- **A new look for forms, public pages and the staff area.** Every template has its own color, choices are never cut off, forms with several steps show progress, and lists, boards, dashboards and records are laid out for a phone and a desktop. A staff board starts with a choice field and shows every choice, including empty ones. Existing portals pick it up on their next Prepare for publishing (runtime template 41); files you edited are left alone and reported.
- **Publish your portal from VS Code.** Run **Publish Your Portal** or select **Publish…** in the form editor. Choose your own Linux server on Amazon, Azure, DigitalOcean or elsewhere, and the extension sends the portal, starts it with HTTPS and checks that it works. Or download a ZIP with everything needed to run it. You can publish again and undo, and a version that fails its check is replaced by the one before. Passwords stay out of the website’s files and the ZIP. [Publish your portal](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/PUBLISHING.md) lists what the server needs and what we have tested.
- In the staff area, a record opened from far down a long list now appears beside its row instead of at the top of the page.
- Confirmation emails now work with a mail server given as an IP address. Existing portals get the change on their next Prepare for publishing.
- **Connect in one screen, without knowing the file name.** Enter your server address, username and password, select **Find my files**, pick a file and select **Connect**. The extension tests the sign-in, saves the connection, opens it and offers to build a web portal or browse your layouts. If you then select **Connect** for another file or server, it asks whether to add a connection or change the first one. The screen opens the first time you use the extension and links to a sample form that needs no server. Your account is sent for the file list only if the server asks for it. You can still type the file name, and Test Connection, Save Profile and proxy connections work as before.
- **The Script Runner shows what the script returned.** A run’s result now leads with FileMaker’s own `scriptResult` and `scriptError` (plus any messages), instead of the request that carried the script. The header says what the panel does: run a script and read its result.
- **Query Builder starts in Browse.** Run lists the layout’s records with the current page size, start and sort and sends no find body. **Find** keeps FileMaker’s operators (equals, begins with, contains, greater than, less than, empty, omit) and refuses to run an empty request, and a saved query still opens Find or JSON.
- **One layout workspace for fields, browse, find and scripts.** Select a layout in Connections, or run **Open Layout Workspace**, to open one panel for that connection and layout: fields in layout order with related portals and value lists, record browsing that sends no find body, and the way on to the existing Query Builder and Script Runner. The existing commands stay.
- **Reopening a saved layout form honors the selected connection.** Opening an existing layout-derived form from another saved FileMaker connection now explains the selected connection (naming any fields that differ on that layout), requires saving before publishing, and updates the project's active connection and metadata when you save.
- **Click a field row to copy its exact FileMaker name.** Clicking a field in the Connections explorer copies its exact name (including spaces) and shows the usual copied confirmation, without opening the context menu. Layout rows still expand to show their fields.
- **Embed a public intake on approved websites.** Author `.fmweb/intake-embeddings.json` with exact HTTPS parent origins and run Prepare for publishing; `DEPLOY.md` provides copyable iframe markup for each form. Only the opted-in `/intake/<id>` document omits `X-Frame-Options: DENY` and sends one `Content-Security-Policy` with `frame-ancestors` for those origins, while submission and uploads keep working same-origin inside the frame. Staff, record, API, upload, unlisted and private preview routes stay protected with `DENY` and `frame-ancestors 'none'`. Runtime template 40 refreshes changed files in existing portals on their next Prepare for publishing.
- **Make a form from a FileMaker layout.** Right-click a layout in Connections and choose **Create FM Web App** to build a form from that layout's writable fields, container file field and portal related sections in layout order, with the layout name as the title. The action skips the starter and field pickers, opens the existing form editor for preview and save, and keeps saved apps for other layouts untouched. A layout with no writable fields explains why and saves nothing.
- **Connection test shows what the account can use.** Test Connection now checks layouts and scripts after signing in and before closing its test session: it names the layout count with up to three sample layouts and the script count, and explains in FileMaker terms when an account signs in but sees no layouts (enable `fmrest` and layout access on its privilege set). A probe failure never turns a working sign-in into a certificate error. The wizard's first screen now shows only profile name, server, database, account and password, with Direct/Proxy and proxy settings under Advanced server options.
- **Clearer first connection flow.** With no saved profile, the Connections welcome view and status-bar menu lead with **Add a connection**. After a successful Connect (including Connect Now), the Connections view opens with that file's layouts expanded; a refused or cancelled sign-in and Disconnect leave focus unchanged.
- **The staff area can show a read-only timeline.** Pick a label field and two Date fields (start and end) in the form editor. Staff get week and month scales, previous/next range navigation, clipped bars that scroll horizontally on a phone, and a chronological list with full dates that opens the existing record detail. Calendar days use integer arithmetic with no time-zone shift; missing, invalid or reversed ranges are counted as skipped, incomplete reads say unavailable instead of showing partial ranges, and workspace grants apply on every request. Runtime template 39 refreshes changed files in existing portals on their next Prepare for publishing.
- **Check every portal for FileMaker layout changes before publishing.** Saving a FileMaker-mapped form now records a baseline schema snapshot automatically. Prepare for publishing runs a read-only dry run comparing each selected portal's mapping and snapshot against fresh metadata from the target connection: renames, removals, incompatible type changes and lost writability block Prepare and name every affected portal and exact field with a remap link, while missing snapshots, cached-only metadata or unavailable field details are reported as unverified instead of a pass.
- Hosted forms report a follow-up script timeout while keeping the saved receipt. A script may still be running on FileMaker Server after the portal times out. Runtime template 36 refreshes the changed files on the next Prepare for publishing.
- **Staff workspaces group views for named accounts.** Author `.fmweb/workspaces.json` and run Prepare for publishing to serve `/workspaces` and `/workspaces/<id>` for the accounts you name. A view in any workspace is limited to its granted accounts (or the optional `restrictedViews` subset); a view in two workspaces accepts either grant, and views in no workspace keep their current access. Grants are resolved on every request across sign-in, list, detail, edits, dashboards, CSV export and staff-only portal views, never promote a view-only account to edit, and fail closed on an invalid manifest. Setup and mid-session revocation steps are in the generated `DEPLOY.md`. Runtime template 38 refreshes changed files in existing portals on their next Prepare for publishing.
- **The staff area can show a dashboard.** Pick a Number field to sum, a field to group by and an optional exact-match filter field in the form editor. Staff get the authorized count, sum and a bar chart with a matching table, aggregated on the server over the complete read; blank amounts count as missing, non-numeric amounts are flagged, and blank groups stay separate from a literal “Unspecified” label. An incomplete read says unavailable instead of showing partial totals. Runtime template 37 refreshes changed files in existing portals on their next Prepare for publishing.
- **Connection wizard handles pasted `.fmp12` names and port 5003.** Pasting `Contacts.fmp12` tests and saves `Contacts`, shows the removed-suffix notice in the wizard, and refuses file paths or `fmnet:` addresses. Entering FileMaker client port 5003 as the Data API address now stops before sign-in and explains to use HTTPS without a port (or the published HTTPS port).
- **Staff timeline weeks before 1970 start on the right Monday.** Pre-1970 anchor days now select the Monday-start week that contains them instead of the following week.
- **Clearer recovery for edited release bundles and preview dashboard reads.** If a file in the active release folder (such as `workspaces.json`) was edited in place, Prepare, Promote and Roll back name the changed file and point to restoring the archived copy; `DEPLOY.md` now warns against editing `.fmweb/deploy/` directly. An oversized or malformed dashboard summary from the private preview bridge now reports unavailable instead of an empty ok response.

## 1.14.0

_Release notes prepared 2026-12-17._

[Upgrading from 1.13.0 to 1.14.0](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md#upgrading-from-1130-to-1140)

We tested an event registration portal over HTTPS against FileMaker Server, including submission, staff readback, redeploy and rollback. [Test results and coverage](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md#release-1140-validation)

- Published portal bundles include a verified npm lockfile and a Node 22 container recipe for a repeatable deployment behind HTTPS.
- Choose the saved forms to include in a portal release, or start preparing the release from the form editor.
- **The staff area can show a grid beside the list.** A form whose columns the author selected gets a sortable, filterable grid in the staff review: staff edit one text or number cell at a time, the record's version travels with it, and a version that went stale keeps the typing and says how to reload. A cell outside the selected columns, a calculated column and a view-only account are refused before anything is written.
- Generated portals build with `npm run build`. Publishing gives clearer recovery instructions for builds inside the active release folder. Unfiltered public record pages require a separate confirmation.
- A form's pages can jump ahead: pick a single-choice input of the page and the answer that sends the visitor to a later page instead of the next one. Any other answer continues in order, and a page the answers skip never writes its answers, related rows or uploads. The form editor configures the jump and refuses to save one whose input, choice or target page was moved or deleted. Runtime template 33 refreshes the changed files in an existing portal on its next Prepare for publishing.

### Fixes

- Hosted forms preserve submission receipts across a restart. If FileMaker may have saved a record before its response was lost, retrying the same submission will not create another record. Runtime template 34 refreshes existing portals on their next Prepare for publishing.

- Update the Markdown renderer to address excessive processing on some inputs.
- **Each related section shows its own rows.** When FileMaker does not name the portal's context, a record view used to repeat the first related section's rows in every section. Each section now gets its own rows. A section that names a portal FileMaker does not return now stays empty instead of taking another section's rows. Runtime template 31 refreshes the changed files in an existing portal on its next Prepare for publishing.
- **A read-only rule keeps a staff field from changing.** A field can be marked read-only in the editor: always, or while another field equals a value. The server refuses a change while the stored or the proposed state is locked, and an unchanged locked value is never written. This ships runtime template 32.

## 1.13.0

_Release notes prepared 2026-12-14._

In 1.13.0, FM Web has ten starters, a review when switching a saved sample to FileMaker fields, and versioned bundles for deploying portals. Existing hosted portals need to be prepared and redeployed to use runtime template 29. See "Upgrading from 1.12.1 to 1.13.0" in [UPGRADE.md](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md#upgrading-from-1121-to-1130).

### What's tested

The macOS and Linux desktop suites each passed 419 assertions against a mock FileMaker Data API. The final VSIX passed an install-to-submission smoke test that verified the saved record in the staff area. Chrome checks covered all ten starters and all ten layout previews with synthetic data.

Earlier live FileMaker Server tests covered portal templates 26 and 27. Live FileMaker Server writes and cloud-to-FileMaker connectivity remain unverified for 1.13.0 (template 29). [Compatibility and test history](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md#release-1130-validation) · [Linux desktop run](https://github.com/SureForgeTech/sureforge-fm-data-api/actions/runs/49465847405)

### Easier to use

- Switching a saved sample to FileMaker fields now shows which inputs, choices, conditions and steps will change. Record pages, confirmation emails, scripts and related rows start turned off in the new draft. You can cancel before opening it.
- Build a Portal can prepare a local version for a named environment, promote the same bundle to another environment, and roll back to its previous forms and layouts. Generated portals now answer `GET /api/health` with their release version, or `unknown` when release metadata is unavailable.
- **Ten starters instead of five.** **Create FM Web App** and **Build a Portal** now also offer **Contact Form**, **Support Ticket**, **Membership Sign-up**, **Suggestion Box** and **RSVP**. Each previews with invented data before you have a server. The new ones show what a form can do beyond plain fields: radio buttons and checkboxes, a question that appears only when an earlier answer calls for it, a form in two steps, and a public list and detail page of what was sent. Your saved apps are not changed.
- **Switching a form in steps to your own FileMaker fields no longer blocks the save.** The new fields start on the first step and a step left empty is removed, so the form opens ready to save. Before, the save was refused until you moved a field or removed the empty step by hand.

### Fixes

- **Generated portals are easier to use on phones, tablets, and desktops.** The ten starters use five styles and keep the organization accent. Form receipts take keyboard focus, and a sample can link to its public list. The layout preview gives Find All its full name and moves Delete away from Create.

- Long field labels keep their spacing when a portal resizes. A busy portal asks visitors to retry record-page requests when its form registry is temporarily full.

- The RSVP sample accepts whole guest counts from 0 to 99 or a blank answer. The Appointment Request sample accepts dates from today onward using the UTC calendar. Both forms show their limits beside the fields.

- Portal health reports the version embedded in the running build and returns HTTP 503 when FileMaker settings are missing or invalid. Only enabled public record views use the shared read limit.

- Publishing updates untouched runtime files from earlier templates. Hosted forms replace the starter’s sample receipt with a submission confirmation and retain custom receipt messages.

- Accepted appointment submissions can still return their original receipt on retry after the UTC date changes.

- Staff can keep historical dates when editing existing records. New appointment submissions still require today or a later date.

- Changing a form input type clears a date or guest-count rule that only applied to the previous input type.

- Publishing, promotion and rollback show the FileMaker destination, record-page access, staff permissions and whether the runtime differs from the installed template. A record page rule for a blank field matches only records where FileMaker explicitly returns a blank value. Hosted forms replace built-in sample instructions and keep custom copy.

- **Prepare for publishing** asks you to approve the exact layout and field mappings for every bundled form. Use **Choose FileMaker fields** to map saved samples before publishing. Sample previews still work.
- **Keep edits for publishing** stops and lists additional runtime files or local lockfiles that the bundle cannot carry. The previous publishing bundle stays active. Keep a verified lockfile with the host copy for repeatable builds.

- **Generated portal guidance points to the active bundle.** It explains which folder to copy, and how to verify the running version after promotion or rollback.

- **A hand-edited settings file can no longer stop the extension from starting.** `filemaker.schema.hashAlgorithm` set to anything that is not text (a number, `true`, `null`, an object or a list) used to fail while the extension was activating, so the extension did not load at all; it now falls back to `sha256`. `filemaker.typegen.outputDir` had the same fault and now falls back to `filemaker-types`.

- **A project can no longer make enterprise mode look switched off.** If you have FileMaker enterprise mode switched on and open a project that turns it off in its own settings, the environment-set commands used to disappear from the Command Palette and About reported enterprise mode as off. Both now follow the enforced value, because a project may only make this setting stricter, never looser.

- **The portal deployment guide now says how to get HSTS.** The generated guide told the operator to forward the original `Host` header but not the scheme, and the portal sends the Strict-Transport-Security header only when it sees the request as HTTPS - which it learns from `X-Forwarded-Proto`. Following the guide exactly therefore left a portal served over HTTPS without HSTS. The guide now includes `proxy_set_header X-Forwarded-Proto $scheme;` for nginx.
- **Counts of one now read correctly.** The Layout Inspector's portal tooltip, the jobs menu, the saved-query export message and the Query Builder, Schema Diff and Record Editor panels said "1 fields", "1 failed rows" and "Exported 1 saved queries." when there was exactly one. They now say "1 field", "1 failed row" and "Exported 1 saved query."

- **More counts of one now read correctly.** The FM Web metadata sync summary, the AI context summary, the batch export warnings and job log, the server self-test facts, the AI chat portal lines, the environment comparison report and the AI record confirmation said "1 layouts", "1 values were not exported" and "1 rows were skipped" when there was exactly one. They now use the singular, and so do the offline status-bar cache warning ("more than 1 hour old") and the AI tool input-validation errors ("at least 1 character.", "at least 1 item.").
- **About now reports enterprise mode the way the extension enforces it.** If a project turns enterprise mode on for itself in `.vscode/filemaker.config.json`, About used to report it as off. It now follows the enforced value, and the diagnostics report says plainly that its settings block shows configured values.

- **About can no longer show enterprise mode as on when nothing enforces it.** A hand-edited settings file holding `"filemaker.enterprise.mode": "true"` as text rather than true/false used to make About say enterprise mode was on while the extension read it as off; the effective-settings report put the same truthy value where a boolean belongs. Both now compare the setting exactly the way the extension enforces it.

- **A published portal can no longer be read in a loop.** Public record reads are now limited to one budget of 120 a minute per server process, counted at the proxy for the record pages and the JSON routes, and a read over the budget is answered with 429 and a `Retry-After` header. Before, nothing limited them, so a loop over more than sixteen published forms asked FileMaker for every record on each request. Set `FMWEB_LIST_MAX_PER_MINUTE` to change the budget; the private preview is not limited.

- **A finished portal release no longer reports a failure.** If the staging folder cannot be removed after a release has already been promoted, the wizard now reports the release that happened instead of an error; the leftover folder stays in `.fmweb/` and can be deleted.

## 1.12.1

_Release notes prepared 2026-12-07._

A small update for people who use Claris's Agentic Development Kit (ADK). Connecting from an ADK project no longer fills in the ADK's Full Access account, and the ADK notes now follow Claris's help and record a first test with the kit. See "Upgrading from 1.12.0 to 1.12.1" in [UPGRADE.md](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md).

### Fixes

- **Connecting from a Claris ADK project no longer fills in the ADK's account.** Claris's ADK uses a Full Access account. The connection wizard now leaves the account name empty and reminds you to use a separate limited account with the fmrest privilege for the connection and any web portal.
- **The ADK notes follow Claris's ADK help.** The README, Web Portal Guide, walkthrough and AI guidance now link Claris's help, call ADK pre-release software as Claris does, and explain that ADK and the portal connect differently (ADK: port 5003, Full Access, Allow ADK Connections; portal: HTTPS with a limited account).
- **The ADK notes now say the kit was tried.** On 2026-12-07 the extension's ADK code was tried with Claris's ADK 0.18.0 and FileMaker Pro 26.1.2: it read the project ADK created, and its AI guidance left ADK's own `AGENTS.md` text alone. The Compatibility page has the details.
- **The docs say what was tested.** The README, User Guide, Compatibility page, upgrade notes and walkthroughs now describe what was tested and no longer list what was not.

## 1.12.0

_Release notes prepared 2026-12-06._

**More capable web forms, with many fixes.** Forms keep FileMaker control styles, collect related rows, offer date pickers and mask concealed fields. Staff can edit records that have dates. Read [UPGRADE.md](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md), "Upgrading from 1.11.0 to 1.12.0", before updating a published portal.

### Fixes

- **A published form no longer stops after 1,000 submissions.** In 1.11.0 it turned away every new submission once it had taken 1,000 since the app last started, until someone restarted the app. It now forgets the oldest saved submission instead, so it keeps working. While a submission is still remembered, resending it with the same answers does not create a second record. A submission whose result was unclear (the record may or may not have been saved) is not forgotten while the app runs, so resending it does not create a second record. After a restart, check FileMaker before resending. When you prepare the form for publishing again, the fixed files replace the 1.11.0 copies; if you edited them, save your edits first, because the extension asks to delete changed files before it writes new ones.
- **Prepare for publishing stops if you cancel the regenerate step.** It used to write the deployment guide and say the folder was ready even though the app had not been updated. The **Export app scaffold** description no longer says it keeps your edits: like every regenerate, it lists changed files and asks before replacing them.
- **The right Node.js version.** The published app needs Node.js 20.9 or later. The README, the User Guide and the generated `DEPLOY.md` said 20.
- **Batch update refuses a spreadsheet with a stray quote mark** and names the line, instead of quietly merging rows and writing the merged text to FileMaker.
- **Very large batch jobs no longer slow the extension down:** each job keeps its first 500 log lines and a count of the rest.
- **The saved copy of your layouts no longer piles up old files** in the project folder.
- **No more "Cache stale" warning unless offline mode is on.**
- **The private web portal preview is sturdier.** A web page on another site can no longer open the preview's live-reload connection, and if one page fails to load the preview shows an error for that page instead of stopping.
- **Typed work is no longer lost without warning.** The Record Editor asks before it replaces unsaved changes when you load another record or switch connection or layout. Fields are locked while a save is running, so nothing typed is overwritten.
- **A script parameter longer than 64 KiB is refused with a message.** It used to run the script with no parameter at all. Over-long saved-query text is refused the same way.
- **The connection wizard no longer mixes up connections.** A proxy API key typed for one connection could be saved into another, and Add Connection could open still holding the last connection's details. A test result now belongs to the details that were tested: editing the form afterwards, or a result arriving late, no longer marks different details as passed. Trusting the server's certificate during a test keeps the pass.
- **If the password cannot be stored, the wizard says the connection was saved** and lets you try the password again, instead of creating another copy of the connection on each retry.
- **An older open connection form can no longer undo a newer save.** If the connection changed since the form was opened, the save is refused and the form shows the latest details. AI access and certificate choices made elsewhere are kept. Save no longer stays on "Saving..." after a failed save, and the form keeps your edits if a save fails after you reopen the connection.
- **Claris ADK projects:** file names written with joining characters (Persian, Arabic, several Indic scripts, emoji sequences) are accepted, while invisible direction-changing characters are still refused. The web portal and user guides open as plain text if the Markdown preview is unavailable, instead of doing nothing.
- **Batch messages use the right singular:** the update confirmation reads "Update 1 record", and finished notices say "1 record" and "1 row checked".
- **When a session expires, several requests at once now sign in again only once.** Before, two could sign in, briefly using an extra FileMaker session and now and then showing an error.
- **Container downloads leave the connection status alone if the extension refuses the download before sending a request.**
- **A workspace trust notice can stay open while you run the command again.**
- **The Record Viewer loads the second record you open.** With layouts already listed it could stay on "Loading record..." while Export and Copy still acted on the earlier record.
- **Layout Mode stays on the layout you were editing** after a reload or when you run Open Layout Mode again. An older layout file keeps one identity instead of being saved as a new file each time it is opened, and opening it no longer writes anything. The designer no longer produces a layout that then refuses to save (an empty object name, or an object dropped above or left of the canvas).
- **Pages that could get stuck recover:** the Query Builder pager while the save-name box is open, and the Script Runner after a server that does not support the request.
- **AI access asks again when a connection is pointed somewhere else.** Consent to read a layout is tied to the server, database and API paths, not only to the connection's name. The script approval dialog now shows the record the script will run on.
- **Findings from a real FileMaker Server on 2026-12-05.** Record lists and staff CSV exports now finish when FileMaker returns error 101 at the end of paging. An unknown record shows “not found,” and staff saving a record that was deleted see that it no longer exists. New submissions and staff edits show up in the record list right away. One-line fields such as names and email addresses stay on one line.
- **Form replies and search.** When a submission is refused, the form says so and keeps the answers available to edit. FileMaker server and account faults show that the portal is temporarily unavailable. A form links directly to its record list when the list is public. The search box stays on screen when no records match, with a “Show all” link to clear the search.
- **Preparing to publish.** Regenerating the app keeps lockfiles and environment files. The export drops copies of forms deleted from the project. Prepare for publishing stops if the portal data export was skipped. Run it again and confirm the export before deploying.
- **More reliable connections and exports.** Connecting again, or pointing a connection at a different server, signs out the earlier session. On direct connections, numbers too long for JavaScript are kept exactly, including long calculated decimals such as 10/3; exports and the record viewer show those values as text, and such columns still sort in number order. Paging past the last record gives an empty page, and an answer from a server without the Data API gives a clearer message. Record ids that would change the request address are refused. Cancelling an export stops the current request, and the extension explains what to do when password storage is off.

### Easier to use

- Messages give a way forward: "offline mode is on" offers **Turn Off Offline Mode**; "no layouts found" says to check that the account can view at least one layout and offers **Edit Connection** and **Diagnose Connection**; snapshot, diagnosis and saved-query notices offer the step they need; a switched-off Script Runner says so and offers **Open Settings**; the field-details row says why details are missing.
- Refreshing the offline copy and generating types for all layouts can be cancelled.
- The connection form adds `https://` to a bare server address and points at the box when the address is wrong. The password note says where passwords are really kept.
- The Record Editor marks each field with a problem, and Record Viewer says plainly that it opens one record by its ID. Several setting descriptions are plainer.
- **Messages say what to do next.** Messages about a switched-off feature name the setting and offer **Open Settings**; messages about an untrusted workspace use one wording and offer **Manage Workspace Trust**; "connect first" messages offer **Connect**. Internal ids are no longer shown.
- **Batch jobs tell you when they finish,** with a **Show Jobs** button, and exports name the saved file with **Open** and reveal buttons.
- **Connect, Disconnect and Diagnose Connection are on a connection's right-click menu.**
- **Refreshing the offline copy shows progress** and ends with how many layouts were saved. The stale-copy notice has a **Refresh now** button.
- **Keyboard:** Enter in the Record ID box loads the record; Ctrl+Enter (Cmd+Enter on a Mac) runs a script, with the same confirmation as the button.
- **Plainer wording** in the connection wizard hints, the Record Editor ("Preview changes", "Changes to be sent"), delete and batch confirmations, Test My Server and the first-run walkthroughs. The README says which commands appear only with power-user mode on.
- **Screen readers:** a field marked invalid in the wizard is cleared when the form is reused.

### Web portal setup

- **Forms can collect related records.** Pick a portal from the FileMaker layout (for example Phone Numbers) and visitors can add one or more rows, which are saved into that portal with the new record in one step. You set how many rows are allowed and which are required. The portal checks every row itself, including value-list choices that FileMaker would accept without checking. Staff see the rows read-only. The publishing guide lists the extra privilege the account needs.
- **Concealed fields stay hidden on web forms.** A FileMaker field set to conceal what is typed (like a password box) is now a masked input on the web form, not a plain text box. An optional radio question also gets a "No answer" choice so a visitor can clear it.
- **Date fields get a date picker.** A date field on a web form, including a FileMaker field shown as a drop-down calendar, now opens the browser's date picker. A stored value that is not a plain date stays visible as text.
- **Staff can edit records that have a date.** The staff screen now reads dates in the same year-month-day order the forms use. Before, saving a record that had a date was refused, and the date box showed blank, so clearing it erased the date. Published record pages and the staff spreadsheet export now show dates in that same order (for example 2026-11-16). Existing filter rules on a date field written as MM/DD/YYYY keep matching the same records.
- **Forms keep FileMaker's control styles.** A field shown on the layout as radio buttons, checkboxes or a calendar becomes radio buttons, a checkbox set (several answers, saved one per line as FileMaker does) or a date picker on the web form. You can switch a choice field between drop-down, radio buttons and checkboxes in the form editor.
- **Value-list dividers are no longer choices.** The "-" line FileMaker uses to separate a value list is left out of forms and pickers.
- **A file must be uploaded again if its upload has expired or was already used,** instead of the form saving the record without the file.
- **Build a Portal's Create and Edit open the form editor**, not a raw file. Opening the saved file is still there for repairs.
- **The web portal guide covers publishing for real:** turning on the Data API and fmrest, a least-privilege account checklist, the FileMaker Server certificate a published portal needs, which web hosts work and how to keep the portal running, what a portal does today, upkeep after renaming fields, and a troubleshooting section for a published portal. The generated DEPLOY.md lists record pages and who can open them.
- Open the Web Portal Guide from Connections, the Getting Started walkthrough, the FileMaker home, the Command Palette, or Build a Portal. ADK projects also get a walkthrough step for connecting and adding guidance for coding agents.
- Hosted ADK addresses work with either `fmnet:/` or `fmnet://` and an optional `.fmp12` suffix. Names with invisible formatting characters are refused, and project file labels show icon notation as text.
- Portal guidance keeps existing Markdown code examples intact and asks you to close an unfinished code fence before writing. The connection wizard explains when to finish a pending request or close the wizard tab and try again.

- Start the connection wizard from a hosted file in an ADK project, or use a saved connection to that file. Add web portal guidance for coding agents to `AGENTS.md` from the Command Palette. The new web portal guide walks through preparing the FileMaker file, testing and publishing. The ADK steps follow Claris's Developer Preview docs.

### For portals already published

**Regenerate and redeploy to get template 27.**

- **Data API connection.** If the FileMaker Data API address uses plain HTTP on another computer, the portal shows “temporarily unavailable.” Use HTTPS, or set `FMWEB_ALLOW_INSECURE_DATA_API=1` on a private network.
- **Submission limits.** Each form accepts up to 60 new submissions per minute by default. Set `FMWEB_INTAKE_MAX_PER_MINUTE` on the host to change the limit.
- **File uploads.** The form refuses `.svg`, `.html`, and `.htm` files unless its accepted-file list names the extension. An uploaded file waits up to 10 minutes for the form to be submitted. When 50 files are waiting, new uploads are refused until some are submitted or expire; waiting files are never dropped. Uploads have their own per-minute limit, the same number as submissions, at most four are read at once, and a file larger than the field allows is refused before it is read. More risky file types are refused unless the form's list names them: macro-enabled Office files, scripts, shortcuts, installers and disk images.
- **Published pages.** The sample forms, sample home page, and developer notices stay in the preview. Portal pages have titles. List, record, and staff pages ask search engines to leave them out. Staff pages and staff-only record views cannot be embedded in another page.
- **Confirmation emails can't be used to send spam.** The subject no longer contains what the visitor typed, and one address gets at most three confirmations an hour. Without a mail server, a published form no longer shows the email text to the visitor.
- **The portal's log on the host names FileMaker's reason** when it refuses the portal, with the next step, for example code 212 (wrong account name or password) or 105 (layout missing). Visitors still see the same general message. No record values or passwords are logged.
- **Safer pages.** No page can be embedded in another site, browsers are told not to guess file types, published HTTPS portals ask browsers to always use HTTPS, and the developer layout pages return "not found" once published. Staff record addresses are checked before anything is sent to FileMaker.
- **A published record list is kept for up to 30 seconds.** A change made directly in FileMaker can take that long to show; changes made through the portal show at once. A successful staff sign-in no longer resets the count of failed attempts.

### Tested on a real FileMaker Server, and an invitation

- Real-server runs on 2026-12-05 and 2026-12-06 are recorded. On 2026-12-06, the extension client passed 28 of 28 checks. Later portal runs with template 27 passed 54 of 54 HTTP checks for an all-controls contact form, 7 of 7 for concealed fields and 34 of 34 for a date picker, including staff date edits and clearing. These used one self-hosted FileMaker Server and the Contacts test database; the server version was not recorded. The portals ran on the maintainer's own computer, and all test records were deleted afterwards. Helping test now starts with **Test My Server**, asks people to try building and publishing a portal too, and a short report form makes sharing results easy.
- **Tested on a real server on 2026-12-05.** The morning client script passed 26 of 26 checks. The expanded script passed 28 of 28 later that day. A generated portal passed 26 of 26 HTTP checks against the same server, including saving a contact through a published form. [What was tested](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md)
- **Help test on your server.** `npm run real:check -w extension` runs the expanded checks on your test database, with 22 checks in read-only mode. The report omits record values and redacts passwords and tokens from reported data. [How to help](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md#help-us-test-on-your-server)

## 1.11.0

_Release notes prepared 2026-12-05._

**Build a web form and put it online.** This release turns FM Web into a small web portal: a form people fill in, a private area where your staff review what came in, and a version you can run on your own web host with VS Code closed. Read [UPGRADE.md](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md), "Upgrading from 1.10.1 to 1.11.0", if you already have portal files from an earlier version.

### Forms

- **More than one page.** Add, rename, reorder and remove pages, and move fields between them. Visitors see one page at a time and only move on when the page is filled in correctly; going back keeps their answers.
- **Questions that appear only when needed.** A field can show only when another answer matches a value. Hidden answers are not sent.
- **File uploads.** A form can ask for a file and store it in a FileMaker container field. You set the largest size and the allowed file types. Only stored container fields are offered (not calculated or global ones). Files never appear on public pages.
- **Confirmation email.** Send the visitor a confirmation with your own subject and message. The record is always saved first; if the email cannot be sent, the visitor is told.
- **Run one FileMaker script after each submission.** You choose the script when you build the form; a visitor cannot pick a different one. If the script fails, the record is still saved.
- **Use your own FileMaker fields.** Container fields are now offered when you pick fields, so a form can ask for a file.

### Staff area

- **Sign in and review submissions.** List them, open one, edit it, and export them as a CSV file (up to 10,000 rows). An edit is refused if someone else changed the record first, instead of overwriting their change.
- **Status board.** Group records into columns by a field you choose and move cards between them.
- **Several staff accounts.** Each account can view only or view and edit. To remove an account, take it out of the host's settings and restart the app.
- **Safer sign-in.** Sign-out really ends the session, a restart signs everyone out, and repeated wrong passwords are slowed down.

### Showing records on the web

- **List and detail pages.** A portal can show a searchable list of records and one record's details, limited to the fields and records the form allows. You choose whether the pages are open to anyone with the link or only to signed-in staff.

### Publishing

- **Prepare for publishing.** Build a Portal now produces a Node.js app ready to build on your host, with a deployment guide and a list of the settings your host needs. Once running, the portal talks to FileMaker with its own account and does not need VS Code.
- **Local preview.** The private preview can save records to your FileMaker server, but it does not upload files; a published portal does. The form tells the visitor when a file was not attached, and still says so after the page is reloaded.

### Container files elsewhere

- **TypeScript client.** The generated client can upload a file to a container field and download it again.
- **Record Viewer.** Save the file in a container field to a folder you choose.

### Fixes

- Build a Portal now says to create the portal first, instead of showing a "no such file or directory" error, when you preview, export or publish one that does not exist yet.
- Staff can save edits to a record whose form requires a file (staff do not upload the file again).
- The CSV export and staff list give clearer messages when there is too much data to send at once.
- Publishing refuses links planted inside the output folder.

### Tested

- The full set of automated tests that drive VS Code passes. One of them installs the extension and follows the path to a working published form against a stand-in FileMaker server; it took 89 seconds of machine time.
- Saving to a real FileMaker Server from a published portal was checked later, on 2026-12-05. [Later real-server results](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md)

## 1.10.1

_Release notes prepared 2026-11-30._

Read [UPGRADE.md](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md), “Upgrading from 1.10.0 to 1.10.1”, before changing a saved connection destination.

- Editing a connection to point at a different server, proxy, account or database now clears its old credentials before saving the new destination. If credential storage fails, the old password or API key cannot be sent to the new destination; enter the new credential again.
- AI record deletion now offers a preview only. FileMaker's Data API cannot check a record's version as part of a delete, so an AI deletion could otherwise remove a record changed after approval. Use **FileMaker: Delete Record** yourself when you need to delete it.

## 1.10.0

_Release notes prepared 2026-11-30._

The Marketplace and user guide screenshots show 1.10.0 with made-up data.

Version 1.10.0 adds FM Web form starters, generated client session and script calls, and easier access to everyday FileMaker commands. It also includes the safety changes prepared as 1.9.1, which was not published. Read [UPGRADE.md](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md), “Upgrading from 1.9.0 to 1.10.0”.

**Changes prepared earlier**

- The repository moved to SureForgeTech/sureforge-fm-data-api, and documentation links point to the new site.
- Changing a connection address clears old certificate exceptions and custom CA files. Saved credentials must be entered again when the gateway path, API path or database changes. Server addresses with query strings or fragments are refused, CA files are limited to 1 MB and cannot contain private keys, and pinned certificates with unreadable validity dates are refused unless explicitly accepted.
- Container fields in FM Web show images and links only from the connection’s own server. High-scale export asks before replacing an existing JSONL file after changing the selected extension. Script failure logs omit parameters and server response details. Projects cannot select performance mode or raise your connection retry limit.

- Closing the Script Runner now stops a run that has not reached the server yet, and a run's own deadline covers its sign-in and the script together.

- A live registration's date now reaches FileMaker as the day the person entered. The form's year-month-day date is sent in FileMaker's month-first order, whatever date order the developer chose for the connection. A direct connection states that order in the request; a proxy connection uses it already.

- A desktop journey now covers the Command Palette's two sides: the everyday commands without the power-user setting, and the power-user commands with it.

- The generated TypeScript client's calls can now run a FileMaker script alongside them and read its result, and it can run one on its own.

- The generated TypeScript client can open and close its own session: sign in with the Data API's Basic account sign-in, and check the token when you need to.

- The Marketplace overview separates the free extension from optional FileMaker consulting, links to current prices, and states the Apache-2.0 license.
- The generated TypeScript client's edit now takes the record's `modId`, so a write can refuse to overwrite a record that changed since it was read.

- Batch update now reads a file that is one record per line (JSONL) or a semicolon-delimited CSV when you say so, and the import shows which date order the server will read the dates in.

- A request that waits for a session is now ended by its own deadline, and says so: the message names the deadline that was in force, in the same words as the other timeout messages.

- The desktop journeys now expect what the product does: the walkthrough's sixth step, the kind a field row carries, the reason an Explorer failure row names, and the script list the Script Runner asks for when it opens.

- Certificate inspection now closes the discovery connection as soon as the certificate is read, cancelled, or times out. Connection diagnostics still verify trust in a separate handshake.

- The private preview now writes its launch link into the preview's own folder, so a run whose browser could not be opened - a CI runner, a remote session - can still reach the preview. The ready message says where to find it.

- The Query Builder treats repeated slashes as literal text in Find conditions. Single slashes in dates still work as before.

- Strengthened the in-memory identifier used to recognize unchanged credentials after a rejected sign-in. The identifier now uses a randomly salted password derivation function.

- Dates can now be read and written in the order you choose. Set **filemaker.dateFormats** to `1` for the locale of the file the dates came from, or to `2` for ISO 8601. The default leaves it to the server, so the option is only sent when you ask for another one.

- AI context exports add a single literal .gitignore rule for the chosen filename. Paths containing line breaks are refused, and repeated exports do not duplicate rules for filenames ending in spaces.

- A script run that asks for its own deadline is no longer ended by a sign-in that started under the shared timeout: when another sign-in is in flight with a shorter deadline, the run signs in for itself instead. The proxy path takes the same deadline for its sign-in.

- The UI test harness counts only the decisions a user actually made: a command or an option that never ran is not counted, the harness's own housekeeping is not counted as a decision, and a journey that drives a second window records its choices in the same measurement.

- The form editor can go back to the invented data: **Try sample fields** in the editor restores the starter's sample fields, so a developer who chose their own fields does not have to start over. The saved app stays unchanged until the replacement is saved.

- The UI test harness now measures every journey it runs: how long it took, and the deliberate choices on the way, are written to `measurements.json` and to the run's report.

- A timeout that happened under a script run's own deadline now names that deadline instead of the shared setting. A request that gives up waiting for a connection that is signing in no longer marks the connection unreachable, and it can now give up at its own deadline instead of waiting for a long run. The Script Runner names its Timeout field, and a script that may still be running, only when a script gave up.

- A script that needs longer than the shared request timeout can ask for its own deadline in the Script Runner. Type the seconds in **Timeout (seconds)**, from 1 to 600; that deadline applies to that run only, and the timeout message still says the change may already have been applied.

- Drafting a form from a prompt now reads three more ways of leaving a field out: a quantifier that counts the fields ("all of the fields but phone"), an exclusion that follows a comma ("include email, phone, excluded"), and an exclusion whose particle follows the field ("leaving phone out").

- The Command Palette now shows the everyday commands by default: the home's four journeys, the extension README's common commands and the walkthrough's steps. The other commands appear when **filemaker.advanced.powerUserMode** is on, and every one of them stays in the FileMaker home, where you can find it by name. Nothing was removed, and the default keyboard shortcuts work as before: `Ctrl+Alt+L` (`Cmd+Alt+L` on macOS) still opens Layout Mode in an FM Web project without the setting.

- The FileMaker home now has a **Find a command** box. It hides the commands that do not mention what you type, and the section they sit in when nothing is left in it, so the full list of commands is usable.

- Build a Portal now asks which starter the app is for, the same starters Create FM Web App offers, and its create, edit, preview, export and layout actions work on that app. It was fixed to the event registration starter, so a service inquiry, appointment request or application could not be built or resumed with it.

- The FileMaker home now names every command the extension contributes, so the advanced tools are one click away in the home as well as in the Command Palette. The home used to name 34 of the 82 commands, which left 22 of them reachable only from the palette.

- Drafting a form from a prompt now reads an exclusion that follows the field it is about, so "include email, phone excluded" leaves phone out instead of suggesting it. "Everything but phone" now reads as the exclusion it is, the way "everything except phone" already did, and "leave out", "leaves out" and "left out" leave a field out too.

- Create FM Web App offers three more starters — Service Inquiry, Appointment Request and Application — beside Event Registration and Feedback or Request Form. Each one starts with invented sample data, so it opens in the visual editor and previews without a FileMaker connection, and each asks for the fields its activity needs.

- Describe a form in Create FM Web App and review suggested FileMaker fields in the visual editor.

- The connection wizard refuses an account name that contains a colon. The account name travels in the sign-in request, where a colon separates it from the password, so a colon in the name would quietly change the password the server reads. A colon in the password still works.

- The Record Viewer, the Record Editor and **Get Record by ID** now say so when a script that ran with the record reported an error. The record itself still loads, as it did before.

- The FileMaker sidebar now says why it could not load layouts, fields or value lists, instead of the same advice for every failure. The reason is the FileMaker error code and what it means, or the kind of connection failure.

- A field in the FileMaker sidebar now says what kind of field it is: calculation, summary, global or container. A calculation, a summary and a container are not written like an ordinary field, so a request that sets one is refused.

- Right-click a field in the FileMaker sidebar and choose **Copy Field Name** to put its exact FileMaker name on the clipboard, ready to paste into a request or a script.

- Right-click a layout in the FileMaker sidebar and choose **Copy Layout Name** to put its exact FileMaker name on the clipboard, ready to paste into a request or a script.

- The Script Runner suggests the scripts the server lists, so the exact script name can be picked instead of typed. The name that runs is still the one in the box.

**FileMaker home**

- **Start Here** opens a FileMaker home panel with the four journeys — Build a Web App, Connect and Test, Browse Data and Help — and an Advanced Tools section for setup, diagnostics, code generation and the rest. Each button runs the matching command. The home is also a button in the Connections panel and a link in the sidebar.

**Licence**

- The licence changes from MIT to Apache-2.0, with a NOTICE file. Releases published before this change keep the MIT licence they shipped with; only new releases carry Apache-2.0.
- The extension's MIT licence now names SureForgeTech as the copyright holder, and the extension's author is SureForgeTech. The licence terms are unchanged.

**FM Web app creation**

- A prompt that states the requirement at the end of a list of fields now marks every field of that list, so "Name and email are required" no longer leaves the first field optional.

- Drafting a form from a prompt now reads "Do not require phone" as a field of the form that is not required, the same as "not required phone". Before, the field was left out of the form and the request was not reported.

- Create FM Web App now starts with a starter: **Event Registration** or **Feedback or Request Form**. The starter names the saved app, so choosing the same one again reopens it. Sample fields come first, so a first sample receipt needs no connection, no code and no JSON editing. The wizard resumes by itself after you open a folder or add a first connection.

- Save to FileMaker opens a private registration form after confirming the connection, database and layout. Submitting creates a real record with the mapped fields; credentials stay in the extension. Persistent submission tracking prevents the same submission from being dispatched again after a restart or uncertain result. Sample preview remains available.

- Create FM Web App guides connection, layout and field selection, then opens a form editor for labels, rules, order and branding without JSON editing. Save and preview uses sample submissions; reopen the command to continue editing. Existing advanced commands are preserved.

**Local portal sample**

- The private preview's form now talks about the submission you are making, not about a registration, so it reads the same for an event registration form and for a feedback or request form.

- Generated file replacement now refuses hard-linked targets, including aliases added during confirmation, so replacing an export cannot change another linked file.

- Export app scaffold now carries saved forms and source layouts into the generated app. Re-export keeps identical files and asks before replacing changed data, including marked generated layouts.

- Build a Portal creates or resumes editable event-registration forms with exact mappings, labels, help, required fields and basic branding, then previews saved definitions privately with sample data.

- VSIX builds now include the runtime template needed to generate and preview FM Web apps without cloning this repository. Existing edited generated files are preserved.

- The source-installed FM Web preview now includes a responsive event-registration sample with shared validation and duplicate-submission protection. It uses synthetic data and creates no FileMaker record.

**Security**

- If a saved server address still carried a password that could not be moved to secure storage, editing the address used to leave the connection on the old server. The new address now takes effect and the old password is dropped; you are asked to enter the password again, as for any changed address.
- Web addresses in error notifications are shown as plain text (for example `https: //example.com`) so text sent by a server cannot become a link you might click.
- The FM Web preview now checks its private session before every request, including the hot-reload connection and other development endpoints that were previously reachable without it.
- The FM Web preview installs exactly the versions in the template's lockfile when the template ships one. The template does not ship a lockfile yet, so for now the preview still resolves versions at start.

**Maintenance**

- Record editing keeps long decimal values exact instead of rounding them during numeric conversion.

- Added the shared form-definition and validation foundation for local registration portals. The guided portal workflow is not available yet.

- Routine small updates to the libraries the extension builds on (axios 1.21.1; the web page generator now uses Next.js 16.4.6). No behavior change is intended.

## 1.9.0

_Release notes prepared 2026-11-13._

Version 1.9.0 is mainly a security and safety release. Batch updates now follow the same write rules as every other change, saved passwords are protected while old saved addresses are cleaned up, the FM Web preview is locked down so only you can use it, and the extension handles hostile or oversized answers from a server safely. It also adds related portal rows to Create Record. Read [UPGRADE.md](https://github.com/SureForgeTech/filemaker-data-api-for-vs-code/blob/main/extension/UPGRADE.md), “Upgrading from 1.8.0 to 1.9.0”.

**New**

- Create Record can add new portal rows alongside a parent record on direct connections. Existing related rows are not edited, and proxy connections say that portal-row creation is unavailable.

**Changes you may notice**

- Batch update follows the same write rules as other changes. It is refused when record editing is switched off by your settings or your administrator, it checks those rules and offline mode again before every row and stops with a plain reason if they change, and it refuses files with more rows than `filemaker.batch.maxRecords`. Dry runs still work because they write nothing. Dry runs still require `filemaker.features.batch.enabled` and a trusted folder. The confirmation names the layout, the profile and the server, with hidden characters shown.
- Trust Server Certificate and Set AI Access now respect locked profiles and the write rules, so like other changes they are unavailable in offline mode.
- Saved server addresses that still contain a user name or password are cleaned up. The password moves to secure storage first, and the address changes only after that worked; if secure storage is unavailable the old entry is kept and nothing is lost. Test Connection keeps its temporary password in memory only, and removing a profile attempts to close its server session first.
- Connect warns once per profile in each session when a remote server is reached over plain `http://`. Log files mask more kinds of tokens.
- In a folder you have not trusted, a project can no longer set enterprise rules with `.vscode/filemaker.config.json`, an offline schema cache is not used, and environment and layout comparison are unavailable until you trust the folder. A cache is also checked against its stored checksum before it is used.
- Three settings that a downloaded project could otherwise set can now only be set in your User settings: the snippet authorization default, the schema hash algorithm and the bridge request limits.
- Write AI Context works without turning on the AI tools setting. It still respects `filemaker.features.ai.enabled`, the enterprise AI policy and offline mode.
- Every response from a server is limited to 64 MiB. Only record GET and find reads (including proxy `getRecord`/`findRecords`) renew their deadline after each 64 KiB; stalled or trickling reads stop. Other requests (scripts, writes, layout metadata, sign-in, sign-out and discovery) have the fixed base deadline from `filemaker.requestTimeoutMs` (default 15000 ms, maximum 120000 ms (2 minutes)). An upload gets a deadline that grows with the size of the file (at least the request timeout, at most 30 minutes). The 30 minute transfer ceiling cannot be raised from settings. Stalled transfers stop.
- Error messages are shown on one line, shortened, with injected links broken, while bracketed codes and file paths stay readable. Copied error reports keep server text inside code blocks.
- Record Editor and Record Viewer open container links only when they point at the connection's own server.
- Suggested file names in save dialogs keep their case and extension with unsafe characters removed; exported data keeps the exact layout and query names.
- Offline metadata cache folders now ignore their own contents in Git. The `.gitignore` itself stays visible and can be committed. Schema snapshots are not ignored, so they can still be committed.
- Environment comparison reports and generated client README files show layout and profile names safely, so a hostile name cannot add links, images or table rows.
- AI approval dialogs, Layout Mode and preview script confirmations, and plugin consent show hidden characters as visible escapes, and refuse values too long to show in full.

**FM Web preview**

- Only one script prompt can be open at a time, with a cooldown of 5 seconds after it closes.
- On Windows, stopping uses `taskkill` with a 5 second limit; restarting shows a warning if stopping the previous preview fails.

- Only you can use the preview. It listens on `127.0.0.1:3000` only, the connection to FileMaker stays on the preview server behind a single-use launch link, and requests without the matching private cookie are refused. Next.js development endpoints, such as live reload, are outside that check.
- VS Code asks before the preview installs or starts, and before any script runs from a layout or a preview button, showing the exact script, its escaped parameter and the connection host. Cancelling stops the preview and removes its saved address and token.
- The preview runs from a clean private copy with install scripts turned off. Your npm configuration and any edited or added runtime files are left alone and listed as ignored. Only the explicit generation command deletes files, and only after you confirm them by name.
- On Windows the preview finds Node.js and npm, stops everything it started when you cancel, removes its private files, and no longer flashes a console window. Proxy and extra certificate settings pass through, so installs work on company networks.
- Old marked temporary preview folders are removed only when older than one day and their owning extension-host process no longer exists (checked by process id). A layout with an edited or linked generated file is skipped with a warning instead of stopping the preview.
- Layout link actions open only `http` and `https` addresses, and script names and parameters reach the preview connection exactly as written.

**Fixes**

- Batch exports keep the configured record cap even when the server returns too many rows, and batch CSV export keeps Unicode line and paragraph separators without failing on newer VS Code versions.
- Crafted portal notes, numbers, certificate names and AI error text can no longer freeze the extension.
- Generated app updates recognize the current dependency lists while keeping your edits.
- Offline schema caches keep working after the hash algorithm setting changes, and altered content is still rejected.

**Behind the scenes**

- The mock Data API answers the calls that Test Connection makes, so Test Connection passes all three steps against the mock, and a new first-run test (test the connection, save the profile, connect, run the first query) runs against it.
- Publishing and development tools are patched for a glob matcher advisory, and release packaging installs without running install scripts.

## 1.8.0

_Release notes prepared 2026-11-02._

Version 1.8.0 adds restored Query Builder sessions, cancellable searches and keyboard shortcuts. It improves certificate setup, sign-in recovery, workspace-trust handling and field presentation, and hardens generated files and saved credentials. Read [UPGRADE.md](https://github.com/SureForgeTech/filemaker-data-api-for-vs-code/blob/main/extension/UPGRADE.md), “Upgrading from 1.7.0 to 1.8.0”.

- [FIX] Record Editor Save no longer stays at “Saving…” when VS Code restarts the extension after workspace trust is withdrawn; the panel explains how to reopen and warns the user to check the record before retrying.
- [INTERNAL] The unit tests no longer pass an IP address as a TLS server name, which Node 22 warns about and Node 26 rejects.
- [INTERNAL] The real VS Code proxy-patch TLS test now skips, with the reason logged, when a plain TCP connection to this machine's own LAN address cannot be opened. Once TCP connects, every certificate, pin and sign-in failure still fails the test.
- [SECURITY] Schema snapshots and the offline metadata cache refuse to read, write or delete through a symlink under `.vscode/filemaker`, so a cloned repository cannot point them at files outside the workspace.
- A failure to save the optional offline schema cache no longer fails a layout schema that the server returned; it is logged as a warning instead.
- Script parameters sent through the FM Web bridge keep their spaces, line breaks and empty value exactly as written.
- Log lines that include an error now show the error's name, message and code instead of an empty `{}`, with secrets still hidden.
- A layout named `FileMaker` no longer produces a generated TypeScript client with two `FileMakerRecord` types. Layout names that differ only by letter case, such as `Sales` and `sales`, now get separate generated type files, with short hashes added where needed, so the files no longer swap places when the server lists layouts in a different order. This applies to Generate Types for Layout as well as Generate Types for All Layouts: a single layout is named from the server's layout list when it can be read, and from the files already in the folder when it cannot, so a cached layout still generates. After a layout has been chosen, offline generation uses cached metadata without requesting the server's layout list or attempting sign-in. The Command Palette layout picker and Generate Types for All Layouts still request a server layout list. A generated file that belongs to a different layout is never replaced, and a layout keeps updating the file it already owns, including a numbered one (such as `Sales-1a2b3c4d-1.ts`) given out by an earlier run, even when numbers in between are missing. Newly generated files carry a `Layout SHA-256` line that identifies the layout without printing its name; older files are only recognised when their `Layout:` line shows the name unambiguously, and any other generated file is left untouched. Delete any old `Sales.ts`-style file left by an earlier build.
- A restored Query Builder tab now uses the current extension folder and script settings instead of the ones saved before the window reload.
- The Query Builder keeps the previous results available to export when a later search is canceled.
- FM Web displays, validates and saves a repeated field under its lowest available repetition key when `Name(1)` is absent.
- [SECURITY] Open Generated Types Folder refuses output paths that pass through a symlink outside the workspace.
- The Query Builder can cancel a search while it is still loading its connection profile, and closing the panel stops that search.
- The Query Builder now restores the page size and offset after a window reload for the same connection and layout; host saved-query values take precedence.

- Canceling Browse for a CA certificate keeps the previously selected file path.
- Saved connection secrets are decrypted with a fixed 16-byte tag check, so a shortened or tampered tag is refused instead of being misread. Secrets saved earlier keep working. No known exploit.
- The extension's panels now ignore messages that do not come from VS Code itself, so a stray or badly formed message is dropped before it can act. No known exploit.
- Files written for generated pages, type generation and AI context now stay inside their folder: a path that tries to escape is refused instead of written. No known exploit.
- The Marketplace listing README now has a Security & Trust section right after the product tour: credentials stay in the OS keychain, nothing is collected or sent to the authors, an untrusted folder stays read only, and the security policy is one link away.
- A privacy policy at the repository root (PRIVACY.md) now says what the extension stores locally, what never leaves your machine, the proxy-mode exception, which third parties are reached, the GDPR/CCPA stance, and where to send privacy questions; the documentation table, the Marketplace listing and the User Guide all link to it.
- The Marketplace README now opens the product tour with a Query Builder hero screenshot of the Contacts layout: field pickers, a populated find request and the found rows.
- The Marketplace README now shows a GIF of the connection flow: add a connection profile, connect, and open the Query Builder.
- The Query Builder results table sizes its Open column to fit both actions, so View and Edit are both visible and clickable instead of clipping Edit to "View ...".
- The Query Builder remembers the selected connection, layout, find request, editor tab and result view, so reopening the panel after a window reload restores the work in progress instead of an empty form.
- The Query Builder clears restored criteria and sort rows when the layout they were written for is no longer among the profile's layouts, so a saved find is never shown or run against another layout.
- The Query Builder shows a Cancel button while a query is running; pressing it aborts the request in flight and the panel reports the query as cancelled.
- Error toasts can reconnect to the server in one click after a sign-in failure and open the matching troubleshooting page from the toast; more errors now carry that link, including no free sessions, too many sign-in attempts, HTTP 403/404, certificate problems and connection failures.
- Five commands gain default keyboard shortcuts: Open Query Builder `Ctrl+Alt+Q`, Open Record Viewer `Ctrl+Alt+V`, Open Script Runner `Ctrl+Alt+E`, Show Request History `Ctrl+Alt+H` and Open FM Web Layout Mode `Ctrl+Alt+L` (each `Cmd+Alt` on macOS except Show Request History, which stays `Ctrl+Alt+H` to avoid the system's Hide Others shortcut); rebind or clear them in Keyboard Shortcuts as before.

- The Marketplace listing description and the README lead now open with one sentence: connect to any FileMaker Data API server, run queries, browse schema, edit records and export results without leaving VS Code.
- Security: the web page generator now uses Next.js 16.4.2, which fixes three published problems in Next.js (an image-handling flaw and a flaw in the `use cache` feature that could each run code, and a denial-of-service flaw). The extension itself did not use the affected parts, but apps you generated earlier keep their old version: run `npm install next@16.4.2` in `.fmweb/generated/runtime-next` to update them.
- Security: `zod` is updated to 4.6.7, which fixes a published security advisory in zod 4.6.5 (the version 1.7.0 shipped): validating a very large array without a length limit could use all available memory. No behavior change.
- The Record Editor shows fields in the same order as your layout, with the right kind of box for each field. The Viewer, find form and FM Web use the same field rules, and Copy no longer covers record values. A container shows its image and, when that image cannot be shown, its address. A repeated field now appears in FM Web. A required repeated field no longer stops a save, and a repeated column in a portal shows its value.
- Website tables scroll on small screens, documentation links stay on the website, and repeated documentation links are removed.
- Generated FM Web apps can run their own tests and refresh untouched older shared files. Missing field details, stopped previews and save errors have clearer messages; date hints appear while editing and saved messages clear when browsing.
- Layout Mode buttons keep their text readable when pointed at or selected with the keyboard. Effective Settings lines up with other screens and keeps its settings buttons on one line. Disclosure controls and separate tabs use the same size and rounded corners as other controls.
- The generated FM Web page opens again, no longer stretches sideways, and can edit and save records.
- All screens now share the same fonts, buttons, messages and read-only look.
- Read-only values stay easy to read, empty messages remain available to screen readers, and headings, panels and control sizes match across screens. Schema Diff opens with **Show only changes** ticked; clear it to see unchanged fields.
- Panels no longer sit empty when the extension cannot finish a request. The Record Viewer, Record Editor, Query Builder, Script Runner, Connection Wizard, Layout Mode and Schema Diff now say what went wrong instead of waiting forever, and the reason is written to the output channel.
- The user guide, upgrade notes and a changelog by version are now on the project's website.
- Sign-in errors now say what to do: FileMaker error 212 explains both possible causes — a mistyped password or a privilege set missing the `fmrest` extended privilege, with the exact FileMaker Pro path — and the error report now shows the matching Troubleshooting link for errors 212 and 9. Other FileMaker codes keep their existing message.
- The Marketplace listing README now shows the version, last-commit and MIT-license badges under its title.
- The Connection wizard's certificate section has a Browse button that opens the system file picker for a custom CA bundle (PEM, CRT or CER), instead of typing the path by hand.

## 1.7.0

_Released 2026-10-22._

This release helps you avoid overwriting newer records, makes connection problems easier to understand, and keeps exported files and text safer. Your profiles, saved queries and settings carry over. Read [UPGRADE.md](https://github.com/SureForgeTech/filemaker-data-api-for-vs-code/blob/main/extension/UPGRADE.md), “Upgrading from 1.6.0 to 1.7.0”, before your next batch update.

- **Safer batch updates.** Keep the exported record version and choose **Check for newer changes (recommended)**. Records changed since export are left alone with error 306; other rows continue. You can choose **Overwrite even if changed**, or cancel. Files without versions get a warning. Dry runs show how many rows can be checked, and duplicate record rows are skipped.
- **Read-only fields are clear.** When field details are available, calculation, summary and container fields are read-only in the Record Editor, including repeating fields. Use Upload to Container for containers. Batch imports skip those columns with warnings; AI writes refuse them. Global fields stay editable with a session-wide note.
- **List records without a search.** An empty Query Builder search offers **List records instead**. It uses your layout, page size, starting record and sort only when you choose it, on a direct connection. Proxy users are asked to enter a search value.
- **Check your server.** **Test My Server** makes a report using a separate sign-in. It starts with read-only checks; scratch-record and script tests need separate confirmation. **Diagnose Connection** checks an address, network, certificate and Data API without signing in or saving a typed address, explains likely fixes, and can hide the server address when you copy its report.
- **Trust a certificate without changing VS Code's proxy setting.** A trusted fingerprint now works on direct connections under the default setting too. A changed certificate is refused before credentials are sent. A connection with a trusted fingerprint still cannot go through a proxy: the message explains how to use a direct route. Custom CA profiles keep their existing routing. Older Allow self-signed profiles go direct unless an environment proxy applies; proxy failures now name the proxy and relevant settings.
- **Safer exports and imports.** CSV exports keep record IDs and versions separate from similarly named layout fields, include fields missing from the first row, and offer CSV for Excel. Text that looks like a number and its spaces stay text. Export files are replaced only on success; failure or cancellation leaves an existing file alone. A portal note column appears only when related rows are missing. The Record Viewer can load more related rows on direct connections.
- **Keep track of jobs.** **Cancel Job** and **Show Jobs** are always in the Command Palette, even with power-user mode off. Cancellation waits for sent updates to finish and keeps changed, failed and untouched records. Job details offer **Copy failures**, including error codes. Full lists last for the session; after restart each saved list keeps up to 1,000 entries and all counts.
- **Editor themes.** Panels and Layout Mode controls follow light, dark and high-contrast themes, with more readable fields, messages and schema differences.

### Fixes

- Saving or creating text containing a NUL character now warns before FileMaker can drop the rest of the text; choose to remove the character or cancel. Batch rows and AI writes with it are refused. Repeating fields that would become empty are named.
- Create Record can recover from a failed field lookup; opening Edit Record by ID loads that record. Repeated clicks no longer start duplicate requests, and failed queries and scripts clear old results.
- Batch rows with only skipped fields no longer hide later edits. After a lost update reply, a retry checks the record before claiming success; number formats are compared as numbers only for known number fields, while text keeps spaces and leading zeros. An uncertain result asks you to check the record.
- Long script parameters use a stored text field to find a record; an empty layout or missing script result cannot be reported as a successful run. Names with spaces or special characters stay exact. Generated types use the real field types, handle repetitions and repeated names, and generated clients explain empty searches and server errors.
- Generated files ask before replacing unrelated files. The client folder chooser starts in the generated folder. AI context and FM Web pages are protected, edited runtime files stay untouched, and unedited pages from version 1.0.0 can be refreshed. A workspace opened through a symbolic link works; linked output folders are refused with an explanation. FM Web generation and preview still need a source checkout.
- Deleting a saved query from Manage asks first. Invalid saved-query imports explain the problem and leave your queries alone. File and snapshot failures show an error instead of silently stopping.
- Changing the wizard's server address clears its trusted certificate; **Save anyway** is visible, and the wizard explains when a saved password can be kept. Certificate advice distinguishes dates, missing intermediates and Data API failures; diagnosis handles server path prefixes and shows the full fingerprint.
- Cancelling one request no longer cancels another request's sign-in. Renewed sessions let requests continue while old sessions close in the background.
- Portal counts stay with the right record, and failed Load more requests can be tried again. Layout Inspector names repeated fields; field choices and server-test counts avoid duplicates. New Layout Mode fields go below existing objects, and narrow query controls stay inside the panel.
- Error messages hide more passwords, tokens and API keys. Malformed AI hidden-field settings are reported consistently without changing what is hidden. Confirmation dialogs no longer have duplicate Cancel buttons; closing one leaves records and files alone.
- FileMaker Cloud sign-in with a Claris ID is **not supported**. The 2026-10-21 run used one real FileMaker Server whose version was not recorded. [Current compatibility results](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md)

### Maintenance

Internal code was split into smaller parts for upkeep. Dependencies were updated, unused tools removed, and tests and package checks strengthened, with a higher minimum test coverage.

## 1.6.0

_Released 2026-10-19._

This is a minor release. Your profiles, saved queries, settings and stored data carry over unchanged, and no command or setting was removed. Nothing needs to be done for a normal install. **Read [UPGRADE.md](https://github.com/SureForgeTech/filemaker-data-api-for-vs-code/blob/main/extension/UPGRADE.md) ("Upgrading from 1.5.0 to 1.6.0")** for the few behavior changes you may notice.

In short:

- **New:** Layout Mode has standard field sizes and spacing, arranging and standardizing a layout (each undone in one step), and starter templates. The find form, Record Editor, Record Viewer and generated web layout views now show fields the same way.
- **Fixed:** a certificate you trusted could still fail with a misleading "not trusted" error under VS Code's default network setting; the message now says why and names the setting to change. Script runs return only the script's answer, copy-as-code is more exact, and profile changes made in another VS Code window show up within two seconds.

- [FEATURE] Layout Mode adds standard field sizes and spacing, arranging the selection into a standard form and standardizing it (each with one Undo step), and blank, form, two-column and first-portal starter templates (offered for a new, empty web layout). Synced field types and FileMaker field order guide placement; names and behavior bindings stay intact.
- [FEATURE] Find forms, Record Editor, Record Viewer and generated web layout views share Layout Mode field sizes, top labels and responsive spacing. The next time you generate or preview an FM Web app, its managed runtime files are refreshed to template version 3; a managed file you edited is left alone and named in a warning.
- [FIX] A certificate you trusted (pinned) could still fail with a misleading "not trusted" error when VS Code's `http.proxySupport` setting is `override` (its default): VS Code then replaces the extension's own connection, so the extension cannot check the certificate you trusted and VS Code's normal check applies instead. A server whose certificate VS Code trusts anyway (for example from Let's Encrypt) keeps working. Under `override` the trust is not enforced: a different certificate that VS Code trusts would be accepted too. The message now says why, for every kind of request and for proxy connections, and names the fix: set `http.proxySupport` to `fallback`, or install a public certificate on the server and choose **Forget trusted certificate**. The trust dialog, the wizard and the message after trusting say the same.
- [FIX] Script runs return only the script's answer, including the plain GET form. Layouts, scripts and container fields named `.` or `..` are refused before a request is sent, also in proxy mode.
- [FIX] Copied TypeScript keeps a field named `__proto__`. Copied proxy requests keep a trailing slash. Copied API base paths stay as configured (including percent escapes), and curl switches off bracket and brace expansion when needed.
- [FIX] New files written by Write AI Context and new FM Web runtime files are readable by you only; a file that is replaced keeps its permissions (without setuid, setgid or sticky bits).
- [FIX] Folder names keep visible emoji presentation selectors while refusing hidden standalone selectors. The Output panel and Show Effective Settings now warn when `ai.hiddenFields` is a string instead of a list; hiding is unchanged: the whole string still counts as one field name, even with commas.
- [FIX] Profile changes made in another VS Code window refresh the connection status, explorer and AI tools within two seconds; configuration and secret changes also refresh them.
- [FIX] Layout Mode lists fields in FileMaker's field order, not alphabetically. The Record Viewer also asks the server for the layout's field details at the same time as the record when schema metadata is on (it is not added to the request history, and a failure is ignored).
- [INTERNAL] The test mock of FileMaker Server's default certificate now matches a real server exactly, with an end-to-end test of the trust flow. Connection-limit tests no longer depend on timing.

## 1.5.0

_Released 2026-10-19._

This is a minor release. Your profiles, saved queries, settings and stored data carry over unchanged, and no command or setting was removed. Nothing needs to be done for a normal install. **Read [UPGRADE.md](https://github.com/SureForgeTech/filemaker-data-api-for-vs-code/blob/main/extension/UPGRADE.md) ("Upgrading from 1.4.0 to 1.5.0")** for the few behavior changes you may notice.

In short:

- **New:** a read-only `@filemaker` participant in VS Code's Chat view, and copy-as-code for requests (curl, fetch(), `.http`, Postman, TypeScript) from more places.
- **Changed:** scripts now run with the request the Claris Data API Guide documents (one request that reads no record), and layout, script and field names are no longer trimmed, so a name with a leading or trailing space is used exactly as the server lists it.
- **Fixed:** narrow editor panels, the Record Editor and Record Viewer on first open, the Restricted Mode notice in the connection wizard, and several Windows and Linux problems.
- [FEATURE] A read-only `@filemaker` chat participant for VS Code's Chat view (ADR-0005): `/layouts`, `/describe`, `/find` (`Field=value` or plain words that the chosen language model turns into a search, which the extension validates like any tool call) and `/explain`. It uses the AI tools through the same core, so every AI setting, approval, limit, hidden-field rule and the kill switch apply; it offers no write or script command and sends the model only layout and field names and your words, never record values or connection details. Everything from the database is shown as plain text in code blocks (never as a link, image or button), and calls are logged as client `chat participant`. No new setting; the editor floor stays 1.96. See the User Guide, "Chat with @filemaker".
- [FEATURE] Copy a request as code, everywhere. **Copy request** in the Query Builder and Script Runner now offers curl, fetch(), a `.http` file for REST Client, a Postman v2.1 collection and TypeScript (and **Save as .http file…**, which opens an unsaved editor and writes nothing into the workspace); the Record Viewer and Record Editor have **Copy request for this record** (get, edit with a `modId` placeholder, delete; the editor copies the fields you changed); and **FileMaker: Copy Request as Code…** copies login, find, get, create, edit, delete, run script, list layouts, list scripts, layout metadata and container upload for the active connection. The password, session token and API key are never copied (`<REDACTED>`, or with **Include auth header** a variable such as `$FM_TOKEN` or `{{token}}`); an account, query string or fragment typed into the server address is dropped; credential-looking names and values are replaced with `***` and the request says so; names and values are escaped for each format (shell quoting, JavaScript strings including U+2028 and `</script>`, JSON, `.http` line breaks and `{{variables}}`) and layout, field and script names are percent-encoded exactly like the client does. **Run script** is now copied in the form the Claris guide documents (a `GET` with `script.param` in the address), not a `POST` (the documented script endpoint takes only `GET`). See the user guide section "Copy a request as code".
- [SECURITY] Log and diagnostics redaction now also covers single-quoted keys (`{'token': '...'}`) and plain-text `Cookie:`, `Set-Cookie:`, `Authorization:` and `Proxy-Authorization:` lines.
- [SECURITY] Configured file paths (for example `filemaker.ai.contextPath`) now also reject characters that render as blank (Hangul fillers, variation selectors, the combining grapheme joiner), so a path cannot look like a different one.
- [FIX] On Windows, **Write AI Context** and the FM Web runtime generator can now update a file that is marked read-only (for example by a version-control tool): the update used to fail with `EPERM`, where macOS and Linux replaced it. The file stays read-only afterwards.
- [FIX] On Windows, `npm run build` no longer needs `sh` on the PATH, and `npm run package:check` writes `filemaker-data-api-tools-<version>.vsix` instead of a file literally named `...-${npm_package_version}.vsix`; both steps are now Node scripts that behave the same in cmd.exe, PowerShell and a POSIX shell.
- [FIX] On Windows, a repository checked out with `core.autocrlf` (the Git for Windows default) no longer fails `npm run package:check` or the mock dataset check because generated files such as `THIRD_PARTY_NOTICES.txt` came out with CRLF line endings: `.gitattributes` now keeps LF in the working tree on every platform, and both checks also ignore CRLF.
- [FIX] The build commit shown by **About** is now found on Windows when the temp or checkout path contains an 8.3 short name or a different drive-letter case (it said `unknown`).
- [FIX] On Windows, the MCP shim waits up to 30 seconds (it was 8) for PowerShell to report the process start time before it gives up and refuses to connect: PowerShell takes about 2 seconds to start on an idle machine and much longer on a busy one.
- [FIX] An MCP client configured with `--workspace C:\Work\Alpha` now matches the window VS Code reports as `c:\work\alpha` (folder paths are compared without regard to case on Windows).
- [FIX] A connection that drops while FileMaker's answer is still arriving is reported as that: 'The connection to <host> dropped while reading the response, so the answer is incomplete', with a reminder to check whether a change was applied before repeating it. It used to read like a success ('... (HTTP 200)').
- [FIX] **Refresh Schema Cache** now also clears the layout list and layout metadata kept by the connection, so the next refresh reads the layouts from the server again (before, it cleared only the field schema and the old layout list was served until it expired).
- [FIX] Layout names are kept exactly as the server sends them. A layout whose name begins or ends with a space (for example ` Sales`) is no longer trimmed into a different name that cannot be opened, and layouts that differ only in spacing or case stay separate entries; only an identical name (which the Data API cannot tell apart) is listed once.
- [FIX] A malformed `filemaker.ai.hiddenFields` value no longer switches hiding off for the whole scope: non-text entries are ignored and the valid names in the same list still hide (a bare string counts as one name), and the Output panel says so once.
- [FIX] Refreshing a generated FM Web runtime file now keeps the file permissions of the file it replaces, and a write that fails part way (for example a full disk) no longer leaves a hidden `.tmp` file in the generated folder.
- [FIX] The AI server for external tools now writes a line to the Output panel when it rejects a socket folder (for example an `XDG_RUNTIME_DIR` that is open to other users) before falling back to the temp folder, and the error names each folder variable that was tried instead of only the last one (a too-long socket path now names the variable actually in use).
- [FIX] After an untrusted-certificate failure the extension looks at the server certificate once per server and failure for a minute (the result is remembered, including a look that got no answer), instead of paying up to 1.5 s on every failed request.
- [FIX] Scripts run with the request the Claris Data API Guide documents: `GET .../layouts/<layout>/script/<script>?script.param=<text>`. Before, the extension first sent a `POST` to that address (which the Data API does not accept) and then fell back to a find with the script attached, so every script run also read a record. A script run is now one request that reads nothing. Parameters are percent-encoded exactly (a space is `%20`, never `+`; unicode, `|`, `&` and `/` survive). A parameter too long for a URL (about 2,000 characters, as the guide advises) goes in the body of a find limited to one record, the guide's other documented form; with a record id and a too-long parameter you get a clear error instead. The attach-to-another-request form is used only when the server refuses the script endpoint (405, 501 or a FileMaker 404). Script Runner's Copy as curl / fetch now shows the same GET request.
- [FIX] Running a script refuses a script or layout named `.` or `..` with a clear message before anything is sent (a web address would resolve it away and send a different request that reported success), in the client, Script Runner and the AI tool. A script run now returns only the script's answer: when the script is attached to a record or a find, the record's `data` and `dataInfo` are dropped before Layout Mode, the preview bridge or any other caller sees them.
- [FIX] The Record Editor no longer hides the fact that fields are missing. A note under the field list always says that fields your account cannot access are not listed, and when the layout lists fields that the record has no value for it says how many and names them (up to five).
- [FIX] The Record Viewer no longer sits on a loading skeleton. Opened for a record (from a results row, for example) it loads that record by itself; opened without one it shows the form with the hint 'Enter a record ID and select Load Record.'; a failed load shows its error.
- [FIX] The connection wizard says when the workspace is in Restricted Mode. A notice at the top explains what is limited (a profile template in the project is ignored; workspace settings that change how connections and commands behave are ignored until you trust the workspace) and has a **Manage Workspace Trust** button; it disappears when you trust the workspace.
- [FIX] Panels fit narrow editors. A very long layout name no longer widens the layout drop-down (and the whole page) in the Record Editor, Record Viewer and Script Runner: long names are clipped with the full name in the tooltip; buttons wrap; long values break instead of overflowing. The connection wizard's Test button, the Query Builder's menus and request history, the Diagnostics tables (they now scroll inside their cards), and Layout Mode (its three columns narrow, then stack in one scrolling column) work from 360 px up. Checked with the real-VS-Code responsive audit (J14: 360-1100 px, zoom -2 to +2, light, dark and high-contrast themes).
- [FIX] Layout, script and field names are now used exactly everywhere. With layouts `Sales` and ` Sales` (a leading space), choosing ` Sales` no longer turns into `Sales`: a container upload, a script run (Script Runner, Layout Mode, AI tool), a saved query and type generation all use the exact name, so nothing is written to the wrong layout. Generated type files, TypeScript identifiers and VS Code snippet keys for such layouts stay distinct. The Record Editor's hidden-fields note appears only when the layout lists fields the record lacks.
- [FIX] The **Upload to Container** command, the only route to a container upload, keeps the field name exactly as typed or given (a field named ` Photo` is no longer sent as `Photo`); global field names and the FM Web synced field list are kept exactly as well.
- [FIX] Script names read from the server and field names chosen in the Query Builder's find form and sort are kept exactly (a leading or trailing space is part of the name), like layout names.
- [FIX] Layout Mode: a very long field name in the field list no longer widens the whole page; the name is clipped. The connection wizard's section headings also break inside a very long word at a very narrow width.
- [INTERNAL] A stray unclosed `@media` block in the Query Builder stylesheet (introduced in the copy-request menu change, never released) is closed, and a test now checks every webview stylesheet for balanced braces.
- [INTERNAL] Real-VS-Code UI suite triage after the 1.5.0 dry run: J07 uses the Copy request menu; J10c starts a fresh AI session (the 30 calls a minute limit and layout approvals are shared by the whole window, and J10a/J10b had used them) and closes the Chat side bar when done (it left J14 about 160 px narrower); J10c reads the whole Show AI Activity document instead of its visible lines; J14 closes side bars before measuring and stops the AI server if J10b left it running (the command toggles, so the start dialog never appeared); the J14 page-overflow finding now names the elements that reach furthest right.
- [INTERNAL] Compatibility page lists the servers: Server 21.x is targeted, and 19.x, 20.x and custom proxies are expected to work. The Linux keychain troubleshooting row uses the message as the extension logs it (`SecretStorage unavailable (…)`), and the walkthrough step 4 shows the sidebar image.
- [INTERNAL] Marketplace page and User Guide refreshed for the changes since 1.4.0. The three drawn mock-ups in `docs/marketplace/` are replaced by nine real screenshots (query builder, copy as code, record editor, connection wizard, sidebar, schema diff, Layout Mode, `@filemaker` chat and the About message) taken in the real VS Code with the mock Data API and made-up data; they are produced by the new `e2e-ui/journeys/j16-marketplace-screenshots.mjs` (skipped unless `E2E_MARKETPLACE=1`; the chat shot uses the harness's stand-in language model). The README lists certificate trust by fingerprint, Restricted Mode, `@filemaker`, MCP clients and Windows/Linux support without claiming a real-server test; the User Guide gains sections for Windows, Linux and macOS, for names used exactly as typed, for the script `GET` form and its address limit (about 2,000 characters), and for how `@filemaker` behaves in an untrusted workspace.
- [INTERNAL] New `cross-platform` CI job: build, lint, typecheck, unit tests with coverage and package check on `windows-latest` and `ubuntu-latest` (Node 22). It is not a required check. New Windows-only tests run a real named-pipe MCP server and clients, real directory junctions through the discovery, shim-install, path-confinement and FM Web generator checks, read-only file replacement, and an `icacls` check of the discovery file's access rights; several MCP discovery tests that were Unix-only now run on Windows too.
- [INTERNAL] Tests no longer assume Unix: path separators in expectations, a regular file instead of `/dev/null` as an unwritable folder, backslashes in the mock TLS authority's OpenSSL configuration, and CRLF-tolerant reads of `.vscodeignore`.
- [INTERNAL] The mock FileMaker Data API (`npm run mock:server`) now covers the documented Data API surface (sessions with Basic, OAuth headers and Claris ID, productInfo, databases, layouts and scripts with folders, layout metadata, records, find, duplicate, container upload, globals, script endpoint and script parameters), the FileMaker error codes with their HTTP statuses, a configurable 15-minute token lifetime, a session cap, TLS modes, a reference proxy endpoint, an admin control surface (separate port optional) with named failure faults, and a seeded dataset of about 1,400 records of deliberately mixed quality (`test/mock-server/DATASET.md` says which record ids exercise which condition). The endpoint inventory with its Claris sources is in `scripts/mock/ENDPOINTS.md`; `npm run mock:check` runs every implemented endpoint and error code, and `test/unit/mockServer` holds contract tests against the response shapes in the Claris Data API Guide.
- [INTERNAL] Real VS Code UI end-to-end tests (`npm run test:e2e-ui`, not part of `npm test` or CI): Playwright drives the downloaded VS Code desktop app with the built VSIX through twelve user journeys plus failure-mode, AI and MCP server journeys, writing a step report with screenshots. A known-findings list (`e2e-ui/known-findings.json`) lets a run exit 0 when only known findings fail and exit 1 on a new failure; the real Claude Code CLI journey is opt-in (`E2E_CLAUDE=1`). See `extension/e2e-ui/README.md`.
- [INTERNAL] Dependabot now also watches `tools/publish` (the pinned Marketplace publish tool), which has its own lockfile and was not covered before.
- [INTERNAL] Dependencies updated: `zod` 4.6.5 (the one runtime library besides `axios` that ships in the extension) and a round of development tools (`vitest` 5, `@types/node`, `eslint`, `globals`, `prettier`, `@vitest/coverage-v8`). `THIRD_PARTY_NOTICES.txt` is regenerated. No behavior change.

## 1.4.0

_Released 2026-10-18._

This is a minor release. No data migration, and no command or setting was removed; see UPGRADE.md for behaviour changes you may notice. **Read [UPGRADE.md](https://github.com/SureForgeTech/filemaker-data-api-for-vs-code/blob/main/extension/UPGRADE.md) ("Upgrading from 1.3.0 to 1.4.0")** for the behavior changes you may notice: repositories can no longer loosen your policy, new confirmation prompts, generated file names, CSV apostrophes, AI features (off by default), and the FM Web preview needing the repository. The [User Guide](https://github.com/SureForgeTech/filemaker-data-api-for-vs-code/blob/main/extension/docs/USER_GUIDE.md) covers everything below.

- [FEATURE] The extension version is now easy to find. **FileMaker: About / Show Version** shows the version, build (commit and commit date), VS Code, operating system, remote window, workspace trust and language, with **Copy for bug report** (no server address, profile name, user name, token or path), **Open Changelog** and **Report an Issue** (the bug form opens with the version fields filled in). The version also appears in the status bar tooltip, as the FileMaker Explorer description, in the footer of the connection wizard, Query Builder, Record Editor, Layout Mode and Diagnostics Dashboard, on the first Output line at start-up, and in **Show Diagnostics**. The bug report form asks for the About block.
- [FEATURE] Clearer User versus Workspace settings. New **FileMaker: Show Effective Settings** lists every policy-related setting with the value in effect, where it comes from, your User and Workspace values and, when a workspace value is ignored, a plain sentence saying why (the value in effect is read by the code that enforces the rule; for on/off switches the explanation is built from the same reading), with buttons that open the User or Workspace tab at that setting. The extension now tells you once per setting per workspace when a project ships a value that is ignored (with **Don't show again for this workspace**); notification text never contains a value from a settings file. Restricted Mode, multi-root workspaces and `.code-workspace` files are explained, and the settings files are read only in a trusted workspace, with a size cap and without following links. Every setting description starts with **User settings only.**, **Workspace can only make this stricter.** or **Per workspace.**; `filemaker.savedQueries.scope`, `filemaker.schema.snapshots.storage` and `filemaker.typegen.outputDir` are explained (stored values unchanged); **Open AI Settings** opens the User tab. No setting was renamed and no enforcement changed. The user guide has a new "User settings vs Workspace settings in plain words" section.
- [FEATURE] **Test Connection** is now a ladder that says which step failed: reaching the Data API (TLS, name, port, and `/productInfo`, which needs no account), listing the hosted databases (so a wrong database name can be answered with the names the server lists), then signing in. The status bar item shows the real state of the connection from the last request (connecting, connected, sign-in failed, certificate problem, unreachable) instead of always saying connected, and says only that the profile is active before any request has been made.
- [FEATURE] Trust a private or self-signed server by pinning its certificate instead of switching checking off. **Test Connection** (and the **Trust this certificate…** button on a connection error) shows who the certificate is for, its dates and its SHA-256 fingerprint, says why it was refused, and on your approval trusts exactly that one certificate for the connection: host-name and issuer checks are skipped for it only, it is refused if it has expired (unless you accepted that in the dialog), and a different certificate later is a hard failure that offers **Review and re-trust**. Nothing is sent to a server before its certificate is checked. The pin is stored in the new optional profile field `pinnedCertSha256` (never settable from a workspace template). The checkbox for the older setting is gone from the wizard; profiles that already have `allowSelfSigned` keep working, keep a persistent warning in the profile list and status bar, are offered a one-time conversion, and can be converted or switched back to normal checking in the wizard. The custom CA file also trusts your operating system's certificates where VS Code's Node can read them, so a company CA that is only installed in the system store works (set `http.systemCertificates` to false to opt out).
- [FEATURE] New user setting `filemaker.export.neutralizeFormulas` (default on, user settings only; a workspace cannot change it). Turn it off to get CSV exports and **Copy as table** without the leading apostrophe that protects spreadsheets from cells starting with `=`, `+`, `-`, `@`, tab or carriage return. JSON Lines exports never had the apostrophe. Importing a file takes the apostrophe off either way.
- [FEATURE] The connection wizard can trust a private certificate authority. A new **Certificates (advanced)** section has a **Custom CA certificate file** (an absolute path to a PEM file; checked on save and test: it must exist, be a certificate and not hold a private key). It is stored per profile only: a workspace `.filemaker/profile-template.json` cannot set it. Editing a profile in the wizard now keeps its AI access setting unless the server or user changes. (For a server whose certificate has no host names, such as FileMaker Server's default certificate, use the certificate trust dialog described above.)
- [FEATURE] MCP clients such as Claude Code and Cursor can use the AI tools (ADR-0004, phase 3). Off by default: turn on `filemaker.ai.externalServer.enabled` in your user settings, run **FileMaker: Start/Stop AI Server for External Tools**, then **FileMaker: Copy MCP Config for Claude Code / Cursor** and paste the result into the client. The setting is only a permission: the server runs in a window only after you run the command there and confirm its dialog (VS Code remembers that per workspace and starts it again when you reopen it, until you stop it with the same command; turning the setting off stops it everywhere and ends the automatic start for every workspace, also closed ones). A bundled stdio program (needs Node.js 18 or newer on the client's PATH) connects to a local socket (a folder only you can use; on Windows an unguessable named pipe) and proves it holds a per-session token kept in a file only you can read; it checks that the window that wrote the file is still the same process before sending the token. The tools, limits, layout approvals, write dialogs and kill switch are exactly the ones used for VS Code's own agent mode, and the tool list updates when you switch AI off. The name an MCP client gives itself is shown only in **Show AI Activity**. You get a notification when a program connects. Not supported in remote windows. What the tools return goes to the model provider behind your MCP client.
- [FEATURE] AI tools for VS Code language-model clients such as Copilot agent mode (ADR-0004, phase 2). Off by default: set `filemaker.ai.enabled` in your user settings, pick a connection with **FileMaker: Set AI Access for Connection** (profiles gain `aiAccess`: none, read or write; default none), and tools can list layouts and scripts, describe a layout, find and read records (closed query form, 50 records per call, 500 per session, 30 calls a minute) and explain error codes. Each layout asks for approval once per session. `filemaker.ai.allowWrites` adds create, edit and delete of one record at a time, and `filemaker.ai.allowScripts` adds running scripts from `filemaker.ai.scriptAllowlist`; every write asks in a dialog that cannot be set to always allow, built by the extension from a fresh read of the record (delete needs the record id typed; an edit sent with the modId read at that time is refused if the record changed). A write is limited to 10 fields and 200 characters per value so the dialog shows all of it, and is refused if it cannot. Write attempts are capped at 10 a session and 3 a minute; the kill switch asks before switching back on and only **Start New AI Session** resets the caps. These settings are read from your user settings only; a workspace or dev container cannot turn them on. `filemaker.ai.hiddenFields` hides fields by name (best effort), `filemaker.features.ai.enabled` and an `ai` entry in `disabledFeatures` can switch AI off, offline mode blocks AI reads too, and tools are not registered in an untrusted workspace. A status bar item shows the state and is a kill switch; **FileMaker: Show AI Activity** shows a log kept outside the workspace. Anything a tool returns goes to your AI model provider; use a FileMaker account with a restricted privilege set. See the README section "AI tools".
- [FEATURE] **FileMaker: Write AI Context** writes a Markdown summary of the layouts you pick (up to 50), their fields and the script names, for AI coding tools to load. Names are written as JSON strings in code blocks, limited to 64 characters of letters, digits, space and `_ - . : ( )` (anything else becomes a placeholder, counted in the header); value-list values, descriptions, the server address, user name and credentials are never included, and the file stays within 20 KB. It is written outside your repository by default (the extension's storage folder) with an offer to copy it into the workspace and to add it to `.gitignore`. `filemaker.ai.contextPath` (user settings only) can point it elsewhere inside the workspace; an existing file only has its marker-delimited section replaced, and symbolic links and paths that leave the workspace are refused. Names of this kind can still carry misleading text that an AI tool might follow; treat the file as data (ADR-0004, phase 1).
- [FEATURE] The Record Editor now refuses to overwrite a record that someone else changed after you opened it. Saving sends the version of the record you loaded, and FileMaker rejects the edit if it no longer matches (error 306). The editor then shows which fields changed since, which of them you also edited, keeps your edits in the form, and offers **Reload record**. Before, the last save silently overwrote the other person's change. Batch update is unchanged.
- [SECURITY] Write AI Context now honours `filemaker.ai.hiddenFields`. The generated context file used to list fields you had hidden from AI tools (for example SSN, Password, Token). They are now left out using the same name matching and the same user-scope reading as the AI tools, and the file and the confirmation say how many were left out (never which).
- [SECURITY] A trusted (pinned) server certificate can no longer be bypassed by an HTTP proxy. With `HTTPS_PROXY` set, the request used to be tunnelled with certificate checking switched off, so the pin was ignored and the password reached whatever answered. Now a connection with a pinned certificate is made directly or not at all: if a proxy applies to the server (`HTTPS_PROXY`, `ALL_PROXY`, ... minus `NO_PROXY`) the extension refuses before sending anything and says to add the server to `NO_PROXY` or use a custom CA file; and even if something hands the agent to a proxy-aware client, the tunnelled connection verifies normally and fails closed. The custom CA file and the unpinned default keep checking certificates through a proxy; the older "skip all checks" setting keeps skipping them, as before.
- [SECURITY] After FileMaker rejects the stored credentials (error 210, 211, 212, 213 or 214), the extension no longer signs in again by itself. Before, every action (each Explorer refresh, each query) sent another failed login, so a changed password could trigger an account lockout. Automatic sign-ins now stop for that connection with a message that says so; they resume when you edit the account or password, or run **Connect** or **Test Connection**. When the server has no free Data API sessions (956) automatic sign-ins wait 30 s, then 60 s, up to 5 minutes. Parallel requests share one login attempt.
- [SECURITY] **Delete Record** now follows the same rules as saving a record: it is refused when `filemaker.features.recordEdit.enabled` is off or enterprise policy disables or restricts record editing (`disabledFeatures: ["recordEdit"]`, viewer role). Before it checked only the general write permission and workspace trust.
- [SECURITY] `filemaker.secrets.fallback` is now an application-scope setting (read from your user settings only), so a repository's `.vscode/settings.json` can no longer switch your secret storage to the workspace-state fallback or turn secret persistence off, and `filemaker.typegen.outputDir` is a restricted setting in untrusted workspaces. If you set `secrets.fallback` in workspace settings, move it to user settings.
- [SECURITY] Query Builder **Copy as table** now applies the same spreadsheet-formula protection as the CSV export: a cell that starts with `=`, `+`, `-`, `@`, tab or carriage return gets a leading apostrophe when pasted (plain numbers and phone numbers are left alone). Before, `=HYPERLINK(...)` from a field value pasted into Excel or Sheets as a live formula.
- [SECURITY] Editing, creating and uploading to records and the Script Runner now need a trusted workspace, as the README and the Marketplace page already said. Before, only Delete Record and Upload to Container checked; **Open Record Editor**, **Edit Record by ID**, **Create Record**, **Open Script Runner** and the editor and runner panels themselves now refuse in an untrusted workspace with a message, and the panels also refuse save, load and run messages if trust is lost.
- [SECURITY] AI tools follow-ups: the approval dialog text may not pass 4,000 characters (escaped characters count, a longer write is refused) and written values are limited to 200 characters; writes also refuse the `[server]`, `[container or server URL omitted]` and `[container field omitted]` placeholders; the server-address scrub matches host-shaped text only, so a user name such as "admin" is left alone in ordinary words; a session reset while a call is in flight can no longer leave the record quota negative; and the policy re-check after a dialog also covers the script allowlist, approved layouts and the target profile.
- [SECURITY] Names that come from a FileMaker database (layout, field and profile names) can no longer put code into generated files. Generated TypeScript types, clients and snippets now escape them for the comment, string or snippet placeholder they land in, so a layout named with `*/` and a line break stays text. Layouts whose names differ in any way that the file name drops or folds (`A/B` and `A:B`, `My Layout` and `My_Layout`, very long names) now get separate files instead of overwriting each other, and names such as `CON` or `..` get safe file names. Generated files for layouts with spaces or punctuation in the name are written under a new name (with a short hash); delete the old ones. Names that differ only in letter case can still collide on case-insensitive file systems.
- [SECURITY] CSV and batch exports no longer let a cell run as a spreadsheet formula: text starting with `=`, `+`, `-`, `@`, tab or carriage return gets a leading apostrophe (plain numbers, signed numbers and phone numbers such as `+1 (555) 123-4567` are left alone). Batch update takes the apostrophe off again when it reads a file. `neutralizeFormulas: false` turns it off in code.
- [SECURITY] The schema snapshot index in `.vscode/filemaker/snapshots` and the offline cache index are checked before use: entries that are not well formed, or whose file name is not a plain `.json` name in that folder, are ignored, so a cloned repository's index can no longer make pruning delete other files. The generated-output folder setting also rejects Windows drive-relative paths such as `D:folder`.
- [SECURITY] Logs, history, metrics and error messages now hide more secrets: the session token in `DELETE /sessions/<token>` (it was recorded in clear in request traces), query parameters such as `access_token`, `sessionToken` and `sig`, JSON fields whose name merely contains `token`, `secret`, `password`, `session` or `apiKey` (for example `sessionToken` or `clientSecret`), and a user name and password written inside a URL.
- [SECURITY] Workspace plugins (`.vscode/filemaker-plugins/`) no longer run just because the folder is trusted: the extension hashes the whole plugin folder (every file under it, not only the entry scripts) and asks once, naming the files and workspace, before importing anything. The approval is remembered by workspace and content, so a changed, added or removed file asks again. A folder with more than 500 files, or one that contains a symbolic link, is refused, with a message saying why.
- [SECURITY] A repository can no longer weaken the enterprise policy. `filemaker.enterprise.mode`, `filemaker.enterprise.role` and `.vscode/filemaker.config.json` can turn enterprise mode on and lower the role for that workspace, but cannot switch it off or raise the role above the one in your own user settings (or the default, `developer`). Before, a repo could unlock plugin loading by setting `enterpriseMode: false` or `role: "admin"`. If you relied on a repo file to grant `admin`, set it in your user settings instead.
- [SECURITY] A repository can no longer loosen your offline mode or feature switches. A workspace `.vscode/settings.json` can switch `filemaker.offline.mode` on or a `filemaker.features.*.enabled` switch off, but cannot undo what is set in your user settings (`filemaker.offline.mode` is now also a restricted setting in untrusted workspaces).
- [SECURITY] The FM Web preview bridge applies your limits: it refuses record changes in offline mode, when record editing is switched off and when the enterprise role disallows `writeOperations` or `recordEdit`, and refuses script runs in offline mode, when the script runner is switched off and when the role disallows `scriptRunner`. The bridge also serves only the active connection and rejects a request that names another profile. Layout Mode prompt text from a layout file is flattened to one line so it cannot fake extra lines in the confirmation.
- [SECURITY] Layout Mode `runScript` behaviours (from a layout file that can come with a repository) now need a trusted workspace, the script runner to be enabled, offline mode off, and the enterprise policy to allow scripts, and they ask before running, naming the script, parameter and connection, and saying when the project file chose that connection.
- [SECURITY] **Start FM Web Preview** now shows what it will run (`npm install` and `npm run dev` in the generated runtime folder, using that folder's `package.json`) and asks first.
- [SECURITY] A `.filemaker/profile-template.json` that arrives with a cloned repository can no longer steer your credentials. It is ignored in an untrusted workspace, it no longer locks the server address, the wizard names the address it points at, and the wizard asks before saving or testing against an address that came from the workspace (unless you already have a profile for that server).
- [SECURITY] Connection wizard: editing a profile's server address, proxy address or user name no longer reuses the saved password, API key or session token for the new target; you are asked to enter the password again. **Test Connection** now uses throwaway credentials, so it never reads, overwrites or clears a real profile's secrets, and it checks the address the same way Save does. In proxy mode the backend `serverUrl` is checked and bound to the saved API key as well as the proxy address. A saved profile with a user name or password in its address stays listed so it can be fixed. The wizard also warns before sending a password to a remote `http://` address, rejects a server address with a username or password in it, validates the proxy endpoint, and checks the shape of the form data it receives.
- [FIX] A panel tab that VS Code restores after a window reload or restart is no longer a dead, empty page. Every panel type (connection wizard, Query Builder, Record Viewer, Record Editor, Script Runner, Layout Mode, Schema Diff, Environment Compare, Diagnostics Dashboard, Effective Settings) now has a serializer that shows a short page saying the panel was closed by the reload and naming the command that opens a working one, and the extension now also starts on `onWebviewPanel` for each of those panel types, so the serializer exists before a saved tab is restored (it still starts when VS Code has finished starting).
- [FIX] A script that ran but returned a script error (for example error 3) no longer shows 'Script execution completed'. Script Runner shows 'Script ran, but it reported an error' with the error code and its meaning, in the error colour; Layout Mode reports the same as a failed script action; a timed-out script now says it may still be running on the server. Script errors 1, 3, 4 and 5 have plain-words meanings.
- [FIX] Commands appear without a window reload. After the connection wizard saves your first profile, **Connect** and **Edit Connection** are available at once, and after **Initialize FM Web Project** the FM Web commands appear (the Command Palette conditions are re-read whenever profiles change or the project file is created, changed or deleted, including outside the extension).
- [FIX] Review fixes for the follow-ups. Effective Settings says a `filemaker.typegen.outputDir` is unusable only when the value in force really is (judged by the rule the code uses), and never because of Restricted Mode. TLS agents are closed when the extension shuts down; a replaced agent waits at least the request timeout plus ten seconds before its sockets are closed, and the cache evicts the least recently used. Generated preview files are written through a temporary file and renamed into place (a link planted at the target is replaced, never followed); a folder where a file belongs gets a plain message. The sign-in pause for error 956 uses Claris's wording ('database or Admin API sessions'), error 1703's advice uses the softened FileMaker Cloud wording, and an untrusted-certificate message offers a CA file only when the certificate is known to list host names (not when the look at the certificate was skipped or failed).
- [FIX] Script errors reported next to a container upload or a find that worked are now shown as a warning (as for create, edit and delete), not only logged. Effective Settings now explains an invalid `filemaker.enterprise.role` in User settings as 'treated as developer' and a `filemaker.typegen.outputDir` that cannot be used as the default folder, and refreshes when the `.code-workspace` file changes. Replaced or evicted TLS agents are closed (after a short grace period) so their sockets do not linger, and a pinned agent no longer changes the request options it is given, so a kept-alive pinned socket is reused instead of being stranded.
- [FIX] Refreshing the generated preview app no longer writes through symbolic links (a link at a managed file, or a folder that links outside the generated runtime, is left alone and the file is named in the warning) and no longer overwrites a file you edited that still carries an older version marker: it is refreshed only if it matches a version the extension shipped; otherwise it is left and named in the warning.
- [FIX] Marketplace builds no longer list **Generate FM Web Next.js App** or **Start FM Web Preview Server**, which only said 'not available in this installation' there: they are hidden from the Command Palette when the installation has no runtime template (checked the way the generator finds it); invoked another way they still give the same plain message. Layout Mode and layout-page generation do not need the template and stay available.
- [FIX] Certificate advice only where it can work. For FileMaker Server's default certificate, and for any certificate that lists no host names, the message and the trust dialog now say to trust the certificate (or install one from a public authority) and no longer end with 'set it as the connection's CA file', which cannot make host-name verification pass; a certificate that does list its host names (a private authority) still gets the CA-file option, second. The trust dialog's 'Why it was refused' line uses the same wording as the error message. A trusted (pinned) certificate behind a proxy is now told what works: add the server's host name to NO_PROXY so the connection goes direct, or forget the pin and use a CA file for a certificate with proper host names (a pinned profile ignores the CA file).
- [FIX] A trusted (pinned) certificate works on every connection, not two of three. The agent kept TLS sessions, and on a resumed session there is no certificate to compare, so the second and third requests were refused as "certificate changed" (Test Connection failed right after you trusted a certificate). A pinned agent now caches no sessions, and a connection that somehow resumed one is refused rather than accepted unchecked. Whether a pinned connection is refused behind a proxy now follows axios's own rules exactly (`HTTPS_PROXY`/`ALL_PROXY` and its two `NO_PROXY` matchers; `npm_config_*` and `HTTP_PROXY` do not count for https), so a pinned connection is not refused for a proxy axios would not use, and does not bypass a required one. The certificate review says it connects directly and ignores the proxy, and the check that recognises FileMaker's default certificate is capped at 1.5 s and skipped behind a proxy.
- [FIX] Certificate messages are shorter and truer. FileMaker Server's own default certificate (recognised by what the server presents) gets the plain "default certificate is self-signed" sentence; any other untrusted chain gets a neutral one that names a missing intermediate certificate as the common cause; neither mentions a screen, so they read the same in a notification and in the wizard. A certificate with no host names says so instead of telling you to "use a name the certificate lists". **Trust this certificate…** is offered only where trusting makes sense (not for a revoked certificate), the certificate text in the trust dialog is stripped of control characters and quoted so it cannot fake lines, IPv6 server addresses work in the review, and the review asks the same confirmation as Test Connection for an address that came from the workspace template. Sign-in details: error 214 is described as possibly temporary; a failed renewal ahead of expiry no longer pauses sign-ins while the current token still works (and is not retried each time); error 1703 pauses automatic sign-ins like the other credential errors; a Test Connection leaves nothing behind in the client.
- [FIX] Error text from a server's reply (a gateway's HTML page) is now cut to a few kilobytes before any processing and stripped of tags in one pass, so a hostile reply of a megabyte of `<` can no longer freeze the extension for seconds. The status bar no longer says "connected" after a gateway error (502, 503, 504) or a cancelled request: a gateway error shows "unreachable" and a cancel leaves the last known state.
- [FIX] A batch update stops the whole job only for errors that mean the account cannot do this at all (9, 205, 207, or rejected credentials). A record hidden by a record-level access rule (error 200, "Record access is denied") fails that record only, with its reason in the failure list, and the job carries on with the rest.
- [FIX] The operating system's certificates are added to Node's own trusted list (including `NODE_EXTRA_CA_CERTS`), not to a bare copy of the built-in list, so a CA added through `NODE_EXTRA_CA_CERTS` keeps working. The system store is read in the background after the extension starts and re-read every ten minutes; a CA installed later is picked up then or on reload.
- [FIX] A failed **Test Connection** shows its reason once (in the message box, not repeated in the red badge), and a certificate problem gets the **Trust this certificate…** (or **Review and re-trust**) button right there. FileMaker Server's own default certificate (a self-signed "Claris" certificate with no names, from a private root) now gets the plain message: this server uses a certificate that is not trusted, you can trust it in the wizard, or install one from a public authority; it pins and connects, and no credentials are sent before the check.
- [FIX] A rejected sign-in against a FileMaker Cloud host (`*.filemaker-cloud.com`) now says that FileMaker Cloud normally uses Claris ID sign-in, which this extension does not support, and that an account name and password may not be accepted by the tenant (it no longer claims they cannot work), instead of looking like a wrong password. The user guide's troubleshooting table explains a plain HTTP 404 as a wrong address or disabled Data API (not "metadata not supported") and names the current `filemaker.requestTimeoutMs` setting.
- [FIX] Proxy mode keeps what FileMaker said. A proxy can now return `fmCode` (FileMaker's error code) and `status` in its `ok: false` reply (documented in ADR-0001); the extension then raises the same error as in direct mode, so the record-changed dialog (306), "no records match" (an empty result, not an error), rejected-credentials handling and the friendly error texts work through a proxy. A proxy reply that is a web page instead of JSON is reported as that, and redirects are not followed. Proxies that do not send these fields behave as before.
- [FIX] The schema cache (layout fields, up to 5 minutes) is now dropped whenever the connection's cached data is: a new sign-in, a sign-out, or saving the profile in the wizard. Before, changing the account in a profile left the old account's fields visible for up to five minutes.
- [FIX] Batch update no longer retries FileMaker's own errors (HTTP 500 with an error code) or counts them towards the circuit breaker, so a read-only account no longer triples the load and stalls the job. It retries only connection and gateway problems, a locked record (301), and 429/503, waiting for the server's `Retry-After`. When the account cannot do the update at all (no privilege, rejected credentials) the job stops once, with FileMaker's reason and the number of records not attempted. A batch export reports `truncated` only when the layout has more records than the cap, not when it has exactly that many.
- [FIX] **Connect** retries only failures that a retry can fix (a refused connection, a timeout, a gateway error, a full session pool). Before, it retried HTTP 500 with FileMaker error 802 (no fmrest privilege or closed file) three times, and never retried a refused connection or a timeout.
- [FIX] A page that is not the Data API (a captive portal, firewall block page, sign-in redirect, empty or cut-off reply) now gives one clear error with the status and content type, instead of `Cannot read properties of undefined`. Redirects are no longer followed (the Data API never redirects; before, a redirect to another server completed a login there and an https-to-http downgrade was followed): the error says where the server pointed. A 200 reply whose first FileMaker message is an error is treated as the error it is. A script error that comes back with a record you saved, created or deleted is shown next to the success. "No records match" (FileMaker error 401) is recognised by its code whether the server sent HTTP 404 or 500, so a batch export no longer fails on the empty last page. A bare 404 is explained as a wrong address, API path or disabled Data API instead of "metadata/script runner not supported", and is no longer cached as unsupported.
- [FIX] Connection failures now say what happened and what to do, whatever part of the extension hit them (Test Connection, Connect, the Explorer, Query Builder, batch jobs, the Script Runner and the AI tools share one mapping by Node error code). An expired or not-yet-valid certificate, a self-signed or privately signed one, a certificate for another name, a missing intermediate certificate, a wrong port (http vs https), old TLS, a refused connection, an unknown host, a timeout and a dropped connection each get their own message with a next step. **Retry** is offered only where trying again can help (not for certificates, and not for FileMaker's own errors such as 802 or a privilege refusal), and **Edit Profile** only for rejected credentials or a wrong database name, no longer for HTTP 403. Friendly text and advice for FileMaker error codes 9, 203, 208, 209, 400, 953, 959, 960, 1630 and 1700-1710 (and the earlier ones) is shared with the AI tools. A 429 or 503 `Retry-After` is read, and a gateway's HTML error page is cut down to short plain text in the error report.
- [FIX] The release job downloads the source-map artifact itself. Before, only the publish job did, so the GitHub release step would have failed after a successful Marketplace publish. The package job now fails if the build produces no source maps.
- [FIX] Connection wizard and TLS: a **Custom CA certificate file** is added to the system's trusted certificates instead of replacing them (before, setting one made every public-CA server fail); an edited or renewed CA file is picked up without restarting VS Code; editing a profile's database or API path (not only the address or user) resets its AI access to none. The AI status-bar click names the real reason when AI is off (offline mode, an untrusted workspace, enterprise policy, a feature switch, or no enabled connection).
- [FIX] The FM Web preview now says plainly when it cannot work. The Marketplace extension does not include the `runtime-next` and `shared` packages the preview app needs, and the generator used to fall back to a bare app with no bridge client that depended on a `shared` folder only the repository has. **Start FM Web Preview** and **Generate Next.js Runtime Template** now stop with a message that the preview needs the repository (or a run from source). Apps generated earlier get their bridge client, data hook and layout client refreshed to the current template (marked `fmweb-managed: runtime template v2`) when they are unmodified or carry an older marker, so the new session token is actually sent; an edited copy is left alone and named in a warning. `.env.local` is written through a temporary file, and refused if it is a symbolic link.
- [FIX] **Create Record** works. It opened the Record Editor in create mode, but the page had no way to create anything and the host rejected the message it would have sent. Create mode now lists the layout's fields (no record ID), has a **Create Record** button, checks the names against the layout and the field hints, asks in a modal naming the connection, layout and fields, sends only the fields you filled in, and shows the new record ID. It needs a trusted workspace, record editing switched on and offline mode off, like Save.
- [FIX] The notice and setting text for the secret-storage fallback no longer call it encryption: `workspace-state` keeps an obfuscated copy keyed from the machine id, which hides secrets from casual viewing but is not protection against anyone with local access.
- [FIX] Marketplace listing and manifest: the homepage and author links point to `https://abdenterprises.com` (the `?ref=vscode` form returned 404); virtual workspaces are declared unsupported (files are written to the workspace folder on disk); the untrusted-workspace description now says the AI tools are not registered there; settings with a fixed set of values (`connectionWizard.requireTestBeforeSave`, `secrets.fallback`, `savedQueries.scope`, `performance.mode`, `schema.snapshots.storage`, `enterprise.role`, both log levels) now explain each choice; the README says Claris and FileMaker are trademarks of Claris International Inc. and that the extension is independent.
- [FIX] Schema snapshot and offline-cache index entries for layouts whose name contains `..` (for example `Q1..Q2`) are no longer dropped as unsafe, so they are listed and pruned like any other. A file name is still refused if it has a path separator, a drive letter, a segment of `.` or `..`, or nothing but dots before `.json`.
- [FIX] Clicking the AI status bar item while AI tools are not on no longer sets the kill switch behind the scenes. Before, enabling AI afterwards left the tools off until you clicked again and confirmed a dialog; now the click explains how to turn AI on and changes nothing.
- [FIX] **Toggle Offline Mode** now switches the mode in your user settings. Before, it wrote the workspace scope, so it failed with no folder open and left a `.vscode/settings.json` in the repository. It also said "Offline mode disabled." when a setting elsewhere kept the mode on; it now reports the mode that is in effect and, if a workspace setting keeps it on, says so. A workspace's own `offline.mode: true` (in `.vscode/settings.json`) can no longer be cleared by the command, because the command only writes your user settings; edit or remove it in the workspace file.
- [FIX] Batch update from a CSV that the batch export wrote no longer sends `modId` (or `recordId`) to FileMaker as a field. Export writes `recordId` and `modId` before the fields; import treated every other column as a field, so re-importing an unedited export failed on the unknown field `modId`. Exactly those two columns (`recordId` and `modId`, case-sensitive) are now skipped; a field named `RecordID` or `ModId` is still a field. As before, a cell that looks like JSON or a plain number is sent as that value (a text field holding `12` becomes the number 12) and empty cells are skipped. A test now exports through the real writer and re-imports with the real parser.
- [FIX] The FM Web preview can now reach the bridge. The bridge has always required an `X-FM-Bridge-Token` header, but nothing sent it, so every request from the preview app was refused with 403. **Start FM Web Preview** now writes the bridge address and the per-session token to `.fmweb/generated/runtime-next/.env.local` (owner-only, with a `.gitignore` beside it that keeps it out of git; the token is never logged) and the generated client sends it. The client also no longer calls `fetch` detached from `window`, which browsers reject with "Illegal invocation". The bridge also refuses edit, create and delete when `filemaker.features.recordEdit.enabled` is off (user setting) or enterprise policy blocks record editing.
- [FIX] A find that matches nothing, or an offset past the last match, now returns an empty result. FileMaker reports that case as HTTP 404 with error 401, and the extension treated it as a failure, so an empty Query Builder result showed an error and a batch export failed on its final request whenever the match count was an exact multiple of the page size, or when nothing matched.
- [FIX] When a session expires, parallel requests now share one renewal instead of each opening its own FileMaker session. Before, five simultaneous requests opened five sessions and left four orphaned on the server until they timed out.
- [INTERNAL] Docs: remove the known-issue notes that #390 fixed (certificate messages and trust dialog, pinned-proxy message, FileMaker Cloud wording, 956 text), say that the FM Web preview commands are hidden when the template is not installed, and describe the managed preview-file refresh and the new script-error warnings for find and upload.
- [INTERNAL] Tests for the gaps reviews flagged: the AI flag in the About block, the build-identity time guard, the Layout Mode footer style properties, the workspace-trust listener of Effective Settings, redirects on every request path, the session-resume backstop, the pinned transport's proxy opt-out, and the template-hash guard that stops a managed runtime file changing without deciding about older copies.
- [INTERNAL] Documentation reconciled with certificate pinning, the settings view and About / Show Version: the user guide has a first-run path for FileMaker Server's default certificate, a rewritten Certificates section, the Test Connection ladder, sign-in pauses and status bar states, batch update behavior, and a rewritten Troubleshooting section linking the failure-mode catalogue; the catalogue's status note and symptom table are current; `extension/UPGRADE.md`, the smoke test (certificate pinning and proxy checks) and the settings table (three badges) are updated.
- [INTERNAL] Release 1.4.0 preparation: the release job now writes the release notes to a file and fails when they are empty (before, a failing notes script could create a release with empty notes), and `docs/JOB_AID_MANUAL_RELEASE.md` describes publishing by hand.
- [INTERNAL] No released version shipped the "Allow self-signed certificate" checkbox: the published build (89c5109) and the 1.3.0 package do not have it, and it first appeared in the 1.4.0 hardening work (#383), so replacing it with certificate pinning changes nothing for an installed 1.3.0. Profiles that already carry the older `allowSelfSigned` field (hand-edited) are still read.
- [INTERNAL] Documentation pass: the user guide is rewritten for 1.4 (first connection, profile templates, every feature, settings reference, troubleshooting, FAQ, and a section on using AI with FileMaker); the Marketplace README and root README are rewritten; `extension/UPGRADE.md` lists the 1.4 behavior changes; the release, cadence and rollback docs describe the current process, with a release checklist that covers non-code work, a manual-publish fallback and a smoke test (`extension/docs/QA/SMOKE_TEST.md`); the security policy is one file (`SECURITY.md`); and stale or duplicate docs are removed (cloud agent, roadmap, funding, marketing plan, install page, the v1.1.0 smoke test, the Marketplace-token job aid, and six FM Web pages merged into `extension/docs/FM_WEB.md`).
- [INTERNAL] Releases attach the external source maps (`sourcemaps-<tag>.tgz`) next to the VSIX so a stack trace from the minified bundle can be symbolicated; `docs/RELEASE.md` and `docs/BUNDLE_SIZE.md` now describe external maps, and `docs/DATA_HANDLING.md`, `docs/security.md` and ADR-0002 call the secret-store fallback obfuscation. The designer-ui build says to build `shared` when `shared/dist` is missing; the bridge compares its token in constant time.
- [INTERNAL] Stop tracking `artifacts/build.log`, `run.log` and `test.log` (local output) and ignore `artifacts/*.log`.
- [INTERNAL] The VSIX now carries `THIRD_PARTY_NOTICES.txt`: the licence text of every package bundled into it (axios and its dependencies, zod, React, and so on), generated by `npm run notices` from the real esbuild metafile and checked by `npm run notices:check` (part of `package:check`) and a unit test, which fail if a bundled package has no licence text or the file is stale. The VSIX also no longer includes `eslint.config.mjs`, `scripts/`, `docs/QA/` or `ARCHITECTURE.md`.
- [INTERNAL] Production build: `dist/extension.js` and the worker are now minified with an external source map that is kept out of the VSIX (it was 6.5 MB with an inline map), the Layout Mode UI bundle is built with `NODE_ENV=production`, minified and without source maps (no React development code), and the build fails with a clear message if the designer-ui bundle breaks (it still skips with a warning when only `extension/` was installed). The bundles are configured in one place, `scripts/esbuild-config.mjs`.
- [INTERNAL] Add `docs/FILEMAKER_FAILURE_MODES.md`, a maintainer catalogue of what goes wrong with FileMaker connections (certificates, network, sign-in, account privileges, server behaviour), what the extension shows today, the gaps found and the mock-server cases needed to test them. Documentation only.
- [INTERNAL] The release pipeline now publishes to the Marketplace with Microsoft Entra ID (a short-lived GitHub OIDC sign-in as a managed identity, `vsce publish --azure-credential`) instead of a personal access token, which Microsoft retires on 2026-12-01. One-time setup is in `docs/JOB_AID_ENTRA_PUBLISHING.md`; until it is done, upload the `.vsix` by hand.
- [INTERNAL] Propose how AI models in VS Code can use the Data API safely (ADR-0004): a generated schema-context file, language-model tools and an MCP server, read-only by default, with user confirmation for every write. Design only; nothing is built yet.
- [INTERNAL] Release pipeline hardening: Marketplace publishing is a separate job that waits for a `marketplace` environment, runs only for a tag on `main` that matches the extension version, and no longer runs `npm ci` while holding `VSCE_PAT` (vsce is installed from its own small lockfile in `tools/publish`, without install scripts). The GitHub release step, which needs write access, is its own job. A stray Claude Code session lock file is no longer tracked.
- [INTERNAL] Add a mock FileMaker Data API for local testing (`npm run mock:server`) and an end-to-end check that runs the real client against it (`npm run mock:check`, 25 checks). It mirrors the documented response shapes and error codes, so it can catch bugs that in-memory fakes cannot; it is not shipped in the extension.

## 1.3.0

- [SECURITY] Webview Content Security Policy nonces now come from the OS random number generator (`crypto.randomInt`) instead of `Math.random()`.
- [FIX] Changes to the enterprise, offline and performance settings are applied one at a time, so overlapping changes can no longer interleave role contexts and plugin reloads, and a failure is logged instead of left unhandled.
- [FIX] Remove the unused `filemaker.telemetry.enabled` setting. The extension collects no telemetry, and the setting did nothing.
- [INTERNAL] Published under the **SureForgeTech** Marketplace publisher (`SureForgeTech.filemaker-data-api-tools`); the source moved to github.com/SureForgeTech/filemaker-data-api-for-vs-code.

## 1.2.0

_First published to the VS Code Marketplace on 2026-10-17 by manual upload under the SureForgeTech publisher, built from main at 0895ca4. This version was never tagged in git._

- [FIX] Remove the **Export Connection Profiles** and **Import Connection Profiles** commands. They were listed in power-user mode but never implemented, so running them failed with "command not found". A test now activates the extension and fails if a contributed command is not registered.
- [FIX] A hand-edited `filemaker.defaultApiBasePath` or `filemaker.defaultApiVersionPath` (or its deprecated `filemakerDataApiTools.*` name) that is not a string, such as `2` or `null`, now falls back to the default (`/fmi/data`, `vLatest`) instead of throwing.
- [FIX] Settings renamed from `filemakerDataApiTools.*` to `filemaker.*` now resolve scope by scope, so a workspace or folder value wins over a user value whichever name it uses, and within one scope the new name wins. Before, any new-name value anywhere hid every old-name value, even a more specific one.
- [FEATURE] Query Builder: build finds with a form (field, condition, value, OR requests, omit, sort) alongside the JSON editor; open any result row in the Record Viewer or Editor; see "Showing 1–100 of N found"; sort the current page by column; copy results as a table; follow the VS Code theme; and run with Ctrl/Cmd+Enter. Paging now uses FileMaker's 1-based offsets, so the next page no longer repeats a record. "begins with" and "equals (whole field)" match from the start of the field, "contains phrase" finds the literal phrase, and symbols such as @ are matched literally. Commands use a FileMaker category with clearer titles, tree rows show at most two inline actions, settings are grouped into sections with one-click migration of deprecated keys, code generation and environment compare show progress, and the walkthrough adds layout inspection and code generation steps.
- [INTERNAL] Keep the generated-client compilation test independent of ambient package types and allow 30 seconds for its full TypeScript compile on shared CI runners.
- [FIX] Simplify profile and layout selection with searchable connection details, a setup action for missing profiles, and loading feedback; validate find inputs, honor cancellation, restore FM Web profile switching, and prevent stale connection-status updates.
- [INTERNAL] Consolidate command selection logic, correct test fixture types and checked array access, and include source and tests in the standard typecheck command.
- [FEATURE] Connection wizard now offers a **Connect Now** action immediately after a profile is saved, so first-run users flow straight from "saved" to an open session without hunting for **FileMaker: Connect** in the Command Palette. Editing an existing profile offers **Reconnect now** instead.

- [FEATURE] Added a Layout Inspector view that shows selected layout fields, portals, value lists, and field validation rules with refreshable session caching.

- Attributed the extension to ABD Enterprises in README and `package.json`:
  - new `author` field pointing at `https://abdenterprises.com`
  - `homepage` now resolves to `abdenterprises.com?ref=vscode` (with the GitHub repo still linked via `repository`)
  - README opens with an ABD attribution line and closes with a consulting-engagement table for users who need integration, migration, or modernization help

## 1.1.0

Major usability, accessibility, security, and reliability release.

### Onboarding

- Added a first-run Getting Started walkthrough (Add Profile → Test Connection → Query Builder) with screenshots and clear action verbs.
- Added a dedicated activity-bar container with a FileMaker icon.
- Added a Welcome view that surfaces **Add Connection Profile** / **Open Walkthrough** when no profiles exist (previously the empty state was buried behind always-present Environment Sets / Jobs roots).
- Connection wizard restored: fixed a crash on load caused by a missing `<form id="wizardForm">` wrapper. Save and Test Connection buttons are now reliably bound.
- Connection wizard collapses advanced server fields (`API Base Path`, `API Version`) under a `<details>` disclosure so first-time users see only what they need.
- Connection wizard shows live progress during Test Connection with phase-by-phase status.
- Walkthrough id computed from `context.extension.id` at runtime so a publisher rename can't silently break the walkthrough; the first-run flag is now only set after the walkthrough opens successfully.

### Connection / Status

- Added a persistent `$(plug) FileMaker: <profile>` status-bar item so you always know whether you're connected and to which profile. Click to open the Explorer.
- Proactive session-token refresh in `fmClient` keeps long-running sessions alive without manual reconnect.
- Exponential-backoff retry on transient login errors during Connect.
- Inline Test Connection result + save guard: badge shows untested / passed / failed / stale; configurable policy (`off` / `warn` / `block`) controls whether saving without a recent test is allowed.

### Errors & Recovery

- Error toasts now offer **Retry / Edit Profile / Open Settings** actions inline. Retry re-invokes the original command; Edit Profile reopens the wizard for the failing profile; Open Settings jumps to the relevant setting key.
- Structured error reports with the full request chain, redacted headers, and a one-click **Copy as Bug Report** action that produces a markdown report safe to paste into an issue.
- Graceful fallback in `secretStore` when VS Code SecretStorage is unavailable (AES-256-GCM PBKDF2 envelope).
- Offline-mode status-bar indicator with stale-cache awareness.
- Circuit-breaker registry plus **Show Circuit Breaker Status** command for diagnosing repeated failures.

### Accessibility

- Connection wizard required fields now mark `aria-required`, render a visible `*`, and link hints via `aria-describedby` so screen-reader users get full context.
- Authentication mode toggle exposes proper `aria-pressed` state.
- Password / username inputs include `autocomplete` hints.
- Focus management: focus lands on the first input on open; Query Builder focuses the profile select after init.

### Discoverability

- Command palette flood: ~33 commands gated behind context keys (`filemaker.hasProfiles`, `filemaker.hasSchemaSnapshots`, `filemaker.enterpriseMode`, `filemaker.advanced.powerUserMode`). New users see only what's relevant; advanced/diagnostic commands stay hidden until needed.
- Power-user mode setting unlocks plugin / circuit-breaker / diagnostics commands.

### Settings

- Deduplicated `filemakerDataApiTools.*` settings under the canonical `filemaker.*` namespace. Legacy keys now carry `markdownDeprecationMessage`; explicit values continue to be honored with a one-time deprecation toast pointing at the new key.
- Validation: `filemaker.schema.hashAlgorithm` is checked against `crypto.getHashes()` at activation; an unsupported value surfaces a toast instead of a silent fallback.
- Declared `capabilities.untrustedWorkspaces` so VS Code's built-in trust banner fires up front (instead of bespoke command-level toasts).

### Documentation

- Rewrote USER_GUIDE.md connection sections to match the actual webview UI (the previous copy described a quick-pick flow that no longer existed).
- Walkthrough markdown gained screenshots reused from the marketplace assets.
- Corrected an incorrect tip claiming profiles were workspace-scoped; profiles are global, only saved queries are workspace-scoped.

### Security & Reliability

- Token-bucket rate limit plus per-session request budget on the FM bridge server.
- Profile cache keys versioned (`v2::`) and include the normalized `serverUrl` to prevent cross-profile cache poisoning.
- Documented proxy threat model; minimized outbound profile payload.
- Structural validator for inbound webview messages.

### Performance

- Replaced 59 per-command `activationEvents` with `onStartupFinished` and lazy command registration.
- `batchExportFind` now streams CSV rows instead of buffering the entire result set.
- Refactored `fmClient` to extract `SessionTokenTracker` for clearer proactive-refresh state.

### Tests

- New unit-test coverage for `schemaService`, `batchService`, error-action selection, deprecated-setting tracking, command-resolution helpers, connection status bar, and webview structural assertions (catches the kind of HTML/JS mismatch that hid the wizard form bug).

## 1.0.0

Production release.

- Complete CRUD: find, get, create, edit, delete records
- Value list support with extraction and explorer integration
- Container field detection and URL resolution
- Portal data utilities with pagination parameters
- Global field support with payload builder/parser
- Compound find queries with omit support
- Duplicate record preparation with auto-enter field filtering
- 253 tests across 58 test files
- Coverage reporting with @vitest/coverage-v8
- Webview rendering stability (loading skeletons, targeted DOM updates, debouncing)
- Responsive CSS with fluid scaling and ARIA accessibility
- Enterprise role guards and workspace trust enforcement
- VS Code Marketplace publishing workflow in CI

## 0.9.0

- Global field support:
  - Added `buildGlobalFieldsPayload()` and `parseGlobalFieldsPayload()` utilities
  - Added `isValidGlobalFieldName()` validation
- Compound find support:
  - Added `buildCompoundFindQuery()` for multi-request finds with omit support
  - Added `parseCompoundFindQuery()` for parsing query arrays back to structured rows
  - Added `validateCompoundFind()` validation
- Duplicate record support:
  - Added `extractDuplicateFieldData()` and `prepareDuplicateFieldData()` utilities
  - Added `isLikelyAutoEnterField()` heuristic for excluding auto-enter fields
- Tests:
  - 10 global field tests, 7 compound find tests, 6 duplicate record tests
  - Total: 253 tests across 58 test files

## 0.8.0

- Portal support:
  - Added `extractPortals()` utility for structured portal data extraction from records
  - Added `extractPortalMetadata()` for parsing portal field metadata from layout info
  - Added `buildPortalParams()` for portal-aware find/get request parameters (limit, offset per portal)
  - Portal field names extracted and sorted, internal fields (recordId/modId) filtered
- Tests:
  - 12 portal utility tests (extraction, metadata, params, edge cases)
  - Total: 226 tests across 55 test files

## 0.7.0

- Value list support:
  - Added `ValueList` and `ValueListItem` types
  - Added `extractValueLists()` utility for parsing layout metadata
  - Value Lists group node in Explorer under each layout
  - Value list items displayed with item count
- Container field support:
  - Added `isContainerField()` utility for field type detection
  - Added `resolveContainerUrl()` for building full download URLs from relative paths
  - Added `isImageContainer()` for detecting image content types
- Tests:
  - 7 value list parser tests (extraction, edge cases, fallbacks)
  - 9 container field utility tests (detection, URL resolution, image detection)
  - Total: 214 tests across 54 test files

## 0.6.0

- Webview rendering stability:
  - Added loading skeleton states to all webviews (no more empty form flash)
  - Replaced full DOM rebuilds with targeted element updates in recordEditor, queryBuilder, recordViewer, scriptRunner
  - Added 200ms debounce to recordEditor field input handlers
  - Fixed layout thrashing in queryBuilder virtual table scroll handler (requestAnimationFrame)
  - Lowered virtualization threshold from 250 to 50 rows
  - Added fade-in transitions for schema diff sections
- Responsive CSS improvements:
  - Fluid max-width, clamp-based font sizing, fluid padding across all webviews
  - Removed fixed min-width on tables (horizontal scroll wrapper instead)
  - Added ARIA attributes for accessibility (aria-live, role=status)
- Test coverage expansion:
  - Added coverage reporting with @vitest/coverage-v8 and lcov output
  - Added ProxyClient unit tests (13 tests covering all public methods)
  - Added command handler tests (registration, common utils parsing)
  - Added webview HTML snapshot tests (CSP nonce, directives, DOM structure)
  - Added fmExplorer tree view tests (root nodes, profile children, refresh)
  - Added utility tests for errorUx, hash, jsonlWriter, csp
  - Added integration tests for createRecord and deleteRecord
  - Total: 191 tests across 52 test files
- Added Create Record support:
  - createRecord method in FMClient and ProxyClient
  - RecordEditor create mode (custom title, confirmation, success message with recordId)
  - FileMaker: Create Record command with layout picker
  - Explorer context menu on layout nodes
- Added Delete Record support:
  - deleteRecord method in FMClient and ProxyClient
  - FileMaker: Delete Record command with confirmation dialog
  - Deletion blocked for viewer role and untrusted workspaces
- Security:
  - Bumped axios 1.13.6 to 1.15.0 (SSRF and header injection fixes)
  - Bumped next 15.5.14 to 15.5.15 (DoS fix)
  - Added npm audit step to CI pipeline

## 0.5.1

- Fixed layout parsing for folder-based FileMaker layout payloads:
  - nested folder nodes are now flattened into selectable layout names
  - layouts under folders (for example `Assets`) now resolve correctly in Query Builder and Explorer
- Added tests for folder/nested layout parsing:
  - unit coverage for mixed layout structures
  - integration coverage for mocked `/layouts` folder responses
- Fixed VSIX packaging defaults:
  - removed `--no-dependencies` from package script to avoid missing runtime modules in installed VSIX files

## 0.5.0

- Quality/hardening release (no major new user-facing feature set).
- Added centralized settings service:
  - defaulting and validation/clamping for key settings
  - trust-aware defaults for snapshot storage/file output flows
- Added shared error infrastructure:
  - typed normalized error model (`src/types/errors.ts`)
  - shared `normalizeError()` utility
  - shared command error UX helper with `Details…` JSON document
- Added shared redaction utility and migrated logging call sites:
  - centralized token/password/header redaction
  - history/job/log pathways aligned on common redaction behavior
- Hardened webviews:
  - common CSP nonce builder
  - message validation helpers for inbound postMessage payloads
  - stricter CSP usage across webview surfaces
- Hardened data client behavior:
  - broader normalized error mapping (auth/server/network/timeout/cancellation)
  - cancellable proxy calls and improved propagation of abort signals
- Validation/sanitization improvements:
  - stronger profile input validation (URL/database/profile IDs)
  - safer output path/file-name handling for generated artifacts
- Testing expansion:
  - new unit tests for normalizeError, redact, settingsService, message validation
  - additional unit/integration coverage for fmClient headers and timeout/abort/non-JSON handling
- CI updates:
  - format check step
  - package validation step
  - stricter lint gate (`--max-warnings=0`)
- Documentation overhaul:
  - refreshed README and ARCHITECTURE
  - added CONTRIBUTING, SECURITY, UPGRADE guides

## 0.4.0

- Added enterprise governance foundations:
  - environment sets (`create/list/store`) for grouped profile workflows
  - cross-environment comparison service with layout presence matrix
  - layout diff across environments with field-level drift output
  - comparison export to JSON/Markdown
  - environment set explorer section and commands
- Added role-based feature controls:
  - `filemaker.enterprise.mode` and `filemaker.enterprise.role`
  - command-layer restriction enforcement (viewer/developer/admin)
  - locked profile handling via enterprise config policy
  - enterprise config parsing from `.vscode/filemaker.config.json`
- Added observability and diagnostics:
  - request tracing with `requestId`
  - rolling metrics store (latency, success/failure, re-auth, cache hit)
  - diagnostics dashboard webview
  - logger support for `filemaker.logging.level`
- Added high-scale performance hardening:
  - `filemaker.performance.mode`
  - high-scale batch export behavior (JSONL-first)
  - adaptive concurrency controller
  - retry/backoff for 429/5xx
  - circuit-breaker protection for repeated batch-update failures
- Added plugin architecture:
  - plugin contracts (`pluginTypes`)
  - plugin lifecycle and loading registry
  - internal + trusted workspace plugin loading
  - safe plugin API wrapper without SecretStorage exposure
  - plugin commands (`Reload Plugins`, `List Active Plugins`)
- Added offline metadata mode:
  - `filemaker.offline.mode`
  - persistent metadata cache store under `.vscode/filemaker/offline-metadata`
  - explorer offline badge
  - toggle offline mode and refresh cache commands
  - schema service cache fallback in offline mode
- Updated explorer structure:
  - `Environment Sets` root
  - `OFFLINE MODE` badge root item when enabled
- Expanded test coverage:
  - unit tests for role guard, environment compare, metrics, adaptive concurrency, circuit breaker, plugin registry, environment set store
  - integration tests for environment compare, offline mode, high-scale export behavior, role guard restrictions

## 0.3.0

- Added schema snapshots and schema diff workflows:
  - capture snapshots per profile/layout
  - workspaceState or workspace-files storage backend
  - diff two snapshots or diff current metadata vs latest snapshot
  - schema diff webview with added/removed/changed sections
  - optional Problems diagnostics publishing for drift detection
- Added type/snippet generation:
  - TypeScript layout artifacts generated into configurable output folder
  - field-name sanitization + mapping constants
  - metadata hash header for rerunnable generation traceability
  - VS Code snippet generation for find/get-record flows
- Added record editing write-back support:
  - new Record Editor webview
  - draft validation + dirty-state handling
  - preview patch JSON before save
  - partial update save via Data API edit endpoint
  - explicit save confirmation with rollback guidance
- Added batch operations + job runner:
  - batch find export with pagination (JSONL/CSV)
  - batch update from CSV/JSON with dry-run default
  - bounded concurrency execution and cancellation support
  - job progress/status tracking + status bar integration
  - persisted recent job summaries
- Hardening improvements:
  - improved cache keys (profile/database/api path aware)
  - best-effort ETag handling for metadata fetches
  - workspace trust gating for file-output and batch features
  - expanded settings surface for v0.3 features
- Added CI workflow:
  - npm install, lint, test, build
  - optional packaging step on tags
- Added tests:
  - unit tests for schema diff, name sanitize, type generation, job runner
  - integration tests for editRecord, snapshot+diff, batch export and batch update behavior

## 0.2.0

- Added Saved Queries v2:
  - workspace/global scope setting
  - schema versioning + migration from v0.1 format
  - run/open/manage/delete/export/import commands
  - explorer integration under profile nodes
- Added schema/field metadata browser:
  - `Fields` tree under layouts
  - metadata cache with TTL
  - graceful unsupported handling
  - refresh schema cache command
- Added Script Runner webview + command:
  - run scripts with layout/context inputs
  - copy as curl/fetch helpers
  - unsupported detection and UI guardrails
- Upgraded Query Builder:
  - load saved query defaults
  - save current query command integration
  - export JSON to editor/file and CSV to file
  - history panel
  - copy as curl/fetch with auth-inclusion toggle
- Added request history store + command (`Show Request History`)
- Added utilities:
  - JSON validation helper
  - CSV exporter
  - snippet generator with default auth redaction
- Added/expanded tests:
  - saved queries store
  - JSON validation
  - snippet redaction
  - CSV escaping
  - history ring buffer
  - schema metadata integration
  - script runner integration
  - saved query run integration

## 0.1.0

- Initial MVP release:
  - Connection profiles with secure secret handling
  - FileMaker Explorer tree view (profiles + layouts)
  - Query Builder and Record Viewer webviews
  - FileMaker Data API client with token lifecycle and 401 retry
  - Direct and proxy auth modes
  - Unit and integration tests (mocked HTTP)
