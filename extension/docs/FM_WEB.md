# FM Web reference

Reference for the FM Web workflow (Layout Mode, generated Next.js runtime and the local bridge). To build, test and publish a portal, follow [The path to a FileMaker web portal](./WEB_PORTAL_PATH.md).

This reference covers 1.17.0. [Upgrade notes](../UPGRADE.md#upgrading-from-1160-to-1170)

## Create FM Web App

**FileMaker: Create FM Web App** is the main entry point. Open it from **Start Here → Build a Web App**, the new-file button above Connections or the first Getting Started step. **Build a Portal → Create or resume the app** opens the same editor for the chosen starter, and **Build a Portal** also offers preview, export and deployment actions.

1. Open a trusted workspace folder. If none is open, the wizard offers to open one and resumes by itself once the window reloads.
2. Choose a starter. To see all fourteen as pictures and have the extension suggest a FileMaker field for each question, run **FileMaker: Choose a Template** instead. The starters are **Event Registration**, **Feedback or Request Form**, **Service Inquiry**, **Appointment Request**, **Application**, **Contact Form**, **Support Ticket**, **Membership Sign-up**, **Suggestion Box**, **RSVP**, **Project Tracker**, **Directory**, **Customer Portal** and **Signed Form**. Marketplace 1.12.1 offers the first five. The starter names the saved app, its file and its preview address, so choosing the same starter again reopens that app. For **Customer Portal**, use **Choose a Template** with your own fields: picking fields from a list makes only the request form, without customer sign-in or record pages.
3. Choose where the fields come from: **Try sample fields** starts immediately with invented data and no connection, **Use FileMaker fields** selects a saved connection, layout and fields, and **Draft form from a prompt** describes the form in your own words. If no connection exists, the flow offers the existing connection setup and resumes once it is saved.
4. For FileMaker fields, choose a saved connection, a layout and the fields. The picker offers writable fields and stored, non-global container fields (which become file uploads). It leaves out calculations, summaries and globals. Exact layout and field names are preserved.
5. For a prompt, describe the form in your own words. The extension suggests the writable fields of the chosen layout that your wording points at, marks the ones you called required or optional, and lists the requests it could not map. Review the suggestions in the field picker and the form editor before saving. Exact layout and field names are preserved, and read-only or ambiguous fields are never suggested. A requirement you take back is read the same way in both wordings: "Do not require phone" and "not required phone" both mark phone as a field of the form that is not required.
6. Customize the form in its editor: title and description, submit/success text, organization and accent color, included fields, labels, help, required rules, input types, maximum lengths and single-choice options. Move fields up or down to set their order. The editor can also change where the fields come from, including **Try sample fields**, which puts the invented data back without starting over. Your saved app stays as it is until you save the replacement.
7. Choose **Save app** to keep the form and layout in the workspace, **Save and preview sample** for a sample-only browser session with invented details, or **Save to FileMaker** to accept real submissions. The latter saves the form, names the connection, database and layout in a native confirmation, and opens a private browser session only after you choose **Enable FileMaker saves**. Submitting that browser form creates a real FileMaker record.
8. Run **Create FM Web App** again to continue editing the saved app. No setup commands or JSON editing are needed for the normal create/customize/preview path.

### The fourteen starters

Each starter previews with **Try sample fields** before you have a server. Project Tracker and Directory are new in 1.15.0.

**Choose a Template** opens a page with a picture of each one. Pick a template, a connection and a layout. The extension compares the names of the layout's fields with the template's questions and suggests a field where the match is clear. It never suggests a key, a field from another table or, on a partial match, a field FileMaker fills in; you can still choose those yourself. Check each one, leave out the questions you do not need, and select **Create my form**. The form keeps the template's questions, steps, record pages and staff views for the fields you matched, uses the layout's own value lists, and also asks for any other field FileMaker requires. If a value list has more than 100 choices, or the template's own choices do not fit the field, the form asks for text instead. Nothing is saved until you save the form.

Suggestion Box, Project Tracker and Directory can also show records to visitors. That is off when you use your own fields: only signed-in staff see records until you select **Let visitors see the records on this layout**, which names the fields visitors will read. You can change it later in the form editor.

The Customer Portal template never starts with records everyone can see. Match its email address question to the FileMaker field that holds each customer's address. A customer signs in with a code sent to that address and sees only the records that carry it, including records that were already on the layout. If you leave the email address out, only signed-in staff can see records. To publish it, download the ZIP and set up email on your host.

Signed Form needs a stored container field for the signature. The visitor draws with a finger, pen or mouse, or types their name instead, and the portal saves the result as a picture in that field. Signed-in staff see the picture on the record in a published portal, and the list shows **Not signed** where it is missing. The record is saved first and the picture right after it, so a lost connection can leave a record without one: the visitor is told, and you ask them to sign again. Use a container that holds nothing else, because anything already in it counts as signed. The picture is not tied to the answers: staff who can edit the record can change what it says after it was signed. To add a signature to another form, include a container field and set its **Input type** to **Signature**. The signature is a picture with the record; the portal does not check who signed, and it is not a certified electronic signature service. Ask your lawyer what your agreement needs.

The public pages of Suggestion Box, Project Tracker and Directory carry no filter, so once one is published they show **every record on the layout the form is mapped to** - not only the ones visitors submitted, up to the walk ceiling of 10,000 records - and nothing holds a submission back for approval. Map it to a layout that holds nothing else, or set its record pages to signed-in staff in the form editor. The public pages leave out a suggestion's name and email, a project's owner, budget and notes, and a person's email.

| Starter                  | What it collects                                                                | What it shows off                                                           |
| ------------------------ | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Event Registration       | Name, email, a session choice, a note                                           | The basic form                                                              |
| Feedback or Request Form | Name, email, a topic, a message                                                 | A drop-down choice                                                          |
| Service Inquiry          | Name, email, the service needed, a message                                      | A drop-down choice                                                          |
| Appointment Request      | Name, email, a date, a time of day, a reason                                    | A date field                                                                |
| Application              | Name, email, a role, a statement                                                | Long answers                                                                |
| Contact Form             | Name, email, a message                                                          | The shortest form there is                                                  |
| Support Ticket           | Name, email, a category, an order number, a priority, details                   | Radio buttons, and a question that appears only when an answer calls for it |
| Membership Sign-up       | Name, email, phone, a plan, interests, a start date                             | A form in two steps, and checkboxes for several answers                     |
| Suggestion Box           | An idea, an area, details, an optional name and email                           | A public list and detail page. The name and email are never shown on them   |
| RSVP                     | Name, email, whether you are coming, guests, dietary needs                      | A number field, and questions asked only of people who are coming           |
| Project Tracker          | A project, its status, start and due dates, who is responsible, a budget, notes | A public status list, a dashboard of budgets by status and a timeline       |
| Directory                | A name, role, department, location, phone, email and how the person can help    | A public searchable list of people, shown as cards                          |
| Customer Portal          | Name, email, what is needed, the kind of request, a date, details               | Customer sign-in: each customer sees only their own requests                |
| Signed Form              | Name, email, what is being signed, agreement, a date, a signature               | A signature drawn or typed, saved as a picture in a container field         |

### Review a switch to FileMaker fields

In 1.13.0, open a saved sample, choose **Choose FileMaker fields** or **Draft form from a prompt**, and select the fields. **Switch this starter to FileMaker fields?** shows retained, new and removed inputs, removed choices and conditions, changed required rules and removed steps when applicable. Matching exact layout and field names keep their settings when both mappings are ordinary fields or both are containers. New inputs go on the first step. Empty steps and conditions whose controlling field was removed are dropped.

Choose **Open draft** to inspect the proposed form. Cancel the review to return without opening a draft. The saved form changes only when you save the draft. Record list and detail pages, related rows, confirmation email and the after-submit script start turned off in the draft. Review newly unconditional questions, replace sample wording and check the new source and audience before re-enabling features. The earlier warning about discarding unsaved edits still applies.

Saves preserve the authored source layout and refuse to replace a form changed by another editor. Reopen the app editor to load those changes. Cancelling field selection creates no app definition. Under **Advanced tools**, **Save and export app** saves the form and generates a local scaffold. **Save and open source layout** saves and opens Layout Mode. Marketplace 1.12.1 labels these actions **Export app** and **Open source layout**. To create the deployment guide and prepare the portal for the host, use **Build a Portal → Prepare for publishing**.

### Save real submissions

Choose FileMaker fields and use a saved connection with permission to create records on the selected layout. **Save to FileMaker** requires workspace trust, online mode and the extension's record-editing and enterprise write permissions. The confirmation approves one private preview session; starting another preview requires confirmation again. Changing the connection or source requires a new confirmed session.

The browser submits only the form identifier, submission identifier and entered values. The extension uses the approved connection, layout and exact field mappings, validates the values again, and creates the record through the existing authenticated FileMaker client. FileMaker credentials stay in the extension; the browser receives only a submission receipt.

Submission tracking is stored in the extension's local storage before a write is dispatched. Repeating the same submission identifier returns its original receipt after success, including after a preview restart. An identifier reused with different values is refused. A timeout or unknown result locks further submission and is never retried automatically; check FileMaker before starting a new submission. This protection follows the submission identifier, not the attendee's name or email, and does not prevent a second submission made with a new identifier or from another installation.

The form identifies real FileMaker mode and reports a successful submission only after a confirmed record-creation response. **Save and preview sample** uses synthetic submissions.

The [Build a Portal actions](#build-a-portal-actions) also include tools for repairing a saved definition and opening its source layout.

## Architecture

Four layers:

1. VS Code extension services (`fmWebProjectService`, `fmWebRuntimeGenerator`, `fmBridgeServer`).
2. The Layout Mode webview (the designer, from `designer-ui/`).
3. The generated Next.js runtime (`.fmweb/generated/runtime-next`, from `runtime-next/`).
4. The shared renderer and schema package (`@fmweb/shared`, from `shared/`).

Flows:

- **Layout authoring:** the webview edits `LayoutDefinition` JSON in `.fmweb/layouts`.
- **Metadata sync:** the extension pulls layouts, fields and script names into `.fmweb/metadata`.
- **Runtime generation:** the extension copies the template app and the generated layout artifacts into `.fmweb/generated`. Recognized untouched files refresh; edited files are kept. Only the explicit generation command offers deletion after a named confirmation.
- **Live data:** the Next.js app calls the extension's localhost bridge (`/fm/*`) for record and script operations. It keeps the found set and current record in session state and carries the record context between web layouts.

Design constraints: webviews never reach FileMaker directly; FileMaker credentials stay in the extension host; the bridge binds to loopback only. The browser calls a route on the private preview server, which adds the bridge token server-side.

## Hosted submission receipts

A deployed portal writes a private claim before sending the create request to FileMaker. If FileMaker saved the record but its reply was lost, retrying with the same submission ID returns an uncertain result, including after a restart. Confirm the record in FileMaker before asking the visitor to submit again. A completed receipt can be replayed without re-creating the record or repeating its email, script or attachments. A replay after a restart does not confirm the outcome of those follow-ups.

The default state folder is `.fmweb-intake-state` beside `runtime-next`. For deployment across releases or in a container, set `FMWEB_INTAKE_STATE_DIR` to the same absolute private writable directory on persistent local storage. Its parent must already exist. Keep it outside the release bundle and web root, and preserve it on upgrades and rollback. Claims contain a fingerprint and, when available, the receipt. There is no automatic expiry. Monitor storage and retain claims while their submission IDs may still be retried. This applies to submissions made after the update and to retries using their original IDs. Continue running one portal process.

## Portal security and credentials

[Security and credentials for a generated portal](PORTAL_SECURITY.md) is the plain-words reference for the person who runs a published portal: where the FileMaker account and the staff passwords live, what the portal stores on disk and in memory, what it logs and sends, how the limits and the duplicate protection behave across a restart, and how to change a credential. The generated `DEPLOY.md` points at the same page.

## Choose what to publish

Use **Prepare for publishing** in **Build a Portal** or in the saved form editor. If the workspace has multiple saved forms, select the forms to include. Give every selected form a FileMaker mapping, then approve the exact mappings. The bundle includes an npm lockfile and a Dockerfile. Build a separate copy on the host and keep the previous release for rollback. [Choose a web host](WEB_PORTAL_PATH.md#choose-a-web-host)

## Portal health

For version 1.13.0 and later. `GET /api/health` returns HTTP 200 with `{"ok":true,"version":"1.2.3"}` when the portal's FileMaker account settings are complete and the endpoint URL passes local validation. Missing or invalid settings return HTTP 503 with `{"ok":false,"version":"1.2.3"}`. The check never contacts FileMaker, so use a separate check for connectivity, authentication, and permissions. Every health response carries `Cache-Control: no-store`. Private previews require the usual preview session and can answer without deployment settings.

The production build embeds the `version` from `portal.meta.json`, beside `runtime-next`. The endpoint accepts up to 128 ASCII letters, digits, dots, underscores, plus signs or hyphens, starting with a letter or digit. The release tooling assigns a positive whole number. Missing or invalid metadata at build time yields `"version":"unknown"`. Editing or replacing the metadata on the host leaves the health version unchanged, even after restarting the same build. Build each release in its own folder and start that build. The version identifies the compiled runtime and does not verify the saved forms or layouts beside it.

An open intake form reads this endpoint about once a minute and whenever its tab comes back, and offers a refresh when the release it was served with no longer matches the answer. A failed check or a version of `"unknown"` is inconclusive and shows nothing, so the form only ever reports a change it saw between two known releases. The answers typed into the form stay on the page while the visitor decides, the browser warns before a refresh or a closed tab would discard them, and no answer is written to browser storage.

## Local portal releases

In 1.13.0, add named environments for separate deployment targets to the existing `.fmweb/project.json`. Use the exact saved connection profile ID. Use unique environment IDs and reserve `default` for projects without named environments. A database override preserves spaces and case. Omitting the database selects that profile’s database. The optional public URL is an HTTPS origin. Keep credentials in the host environment.

```json
{
  "schemaVersion": 1,
  "name": "Registration portal",
  "environments": [
    { "id": "test", "name": "Test", "profileId": "fm-test", "database": "Registration Test" },
    {
      "id": "staging",
      "name": "Staging",
      "profileId": "fm-stage",
      "database": "Registration QA",
      "publicUrl": "https://staging.example.com"
    },
    {
      "id": "live",
      "name": "Live",
      "profileId": "fm-live",
      "database": "Registration",
      "publicUrl": "https://portal.example.com"
    }
  ]
}
```

Choose **Build a Portal → Prepare for publishing**, then the destination. Prepare assigns an increasing project-wide version and writes the build time and original environment ID to `.fmweb/generated/portal.meta.json`. Each destination retains up to five immutable versions under `.fmweb/releases/<id>/<version>/`. The active copy is in `.fmweb/deploy/<id>/` with its deployment guide and blank `.env.example`. Prepare copies the current generated contents of each approved template path, including edits. Its `deployment.json` records the destination profile ID, database and public origin outside the archived artifact. A project with no named environments uses `.fmweb/deploy/default/` for the active bundle and `.fmweb/releases/default/` for history. Prepare also copies the guide and blank environment example to `.fmweb/deploy/` for compatibility. With Marketplace 1.12.1, follow that guide and deploy `runtime-next`, `intakes` and `intake-layouts` together from `.fmweb/generated/`.

Choose **Promote a prepared release** to copy the source environment’s active version to another destination. Promotion requires at least two named environments and uses the destination’s profile and database settings. **Roll back a release** restores the destination’s previous activation, including the bundled forms and layouts. Both operate on prepared bundles, so they work even when you have since edited the source forms. Review the destination, mappings and access before either action activates a bundle. When the bundle contains a custom or older runtime, review its code on the host copy before deployment. The actual FileMaker connection comes from the host’s environment.

Copy the whole active folder to the host as a unit: `portal.meta.json`, `deployment.json`, `DEPLOY.md`, `.env.example`, the `runtime-next` app (including `runtime-next/shared`), `intakes` and `intake-layouts`. Configure the host’s FileMaker URL and credentials for the destination profile and set `FMWEB_DATA_DATABASE` to the exact destination database. From the copied `runtime-next` directory, follow `DEPLOY.md` to install, build and restart the Node process. After starting the new build, request `GET /api/health` at the destination’s public origin. Check for HTTP 200 and compare the version with the active folder’s `portal.meta.json`. To verify build and restart behavior locally with synthetic forms and a loopback stub, run `npm run build -w shared` followed by `node tools/test-portal-runtime.mjs` from the repository root.

### Recover an interrupted release

If the wizard reports another release in progress, let it finish before retrying. On the same machine, retrying recovers a lock left by an exited extension host before it began replacing files, unless another process has since been given that process id - then the lock looks alive and only moving it out of `.fmweb/` clears it. If the wizard says the release needs inspection, close every VS Code window using this workspace, including on other machines, and make a backup of the entire `.fmweb` folder.

For an interruption during replacement, the `transaction` file in `.fmweb/.portal-release-lock/` names the staging folder under `.fmweb/`. Restore the last consistent `deploy/`, `releases/` and `generated/portal.meta.json` together from a pre-operation backup. Keep the staging folder for recovery if you need its `previous/` active bundle or saved files. Once the release folders are consistent and all writers have stopped, move the lock directory out of `.fmweb/`, reopen the workspace and retry. If the interruption happened after a new `releases/<id>/<version>` folder was written but before `generated/portal.meta.json` was replaced, that unreferenced folder must be removed as well, or a later prepare that would reach that version is refused as a version that already exists. The same steps apply to an older empty lock directory.

## Project paths

| Path                                       | Contents                                                                                                                                                 |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.fmweb/layouts`                           | Authored layout definitions                                                                                                                              |
| `.fmweb/metadata`                          | Synced FileMaker metadata cache                                                                                                                          |
| `.fmweb/generated/runtime-next`            | Generated runtime app; `.env.local` contains only a non-secret notice, not live preview credentials                                                      |
| `.fmweb/generated/layouts`                 | Generated runtime layout artifacts                                                                                                                       |
| System temporary folder: `fmweb-preview-*` | Private running copy, dependencies, npm cache, empty npm config files, `.fmweb-preview-owner` ownership marker and `launch-used` single-use launch state |

## Layout schema

`LayoutDefinition` is versioned and validated with Zod (`extension/src/fmweb/layoutSchema.ts`).

Top level: `schemaVersion`, `id`, `name`, `fmLayoutName`, `canvas { width, height, gridSize }`, `objects[]`, `styles`.

Object types: `field`, `text`, `button`, `portal`, `rectangle`, `image`, `tabPanel`.

Every object may carry a `behavior`: `runScript`, `goToWebLayout`, `goToFmLayout`, `openUrl` or `showDialog`, with the extra fields `scriptName`, `targetLayoutId`, `targetFmLayoutName`, `url`, `dialogId` and `parameter`.

`migrateLayoutDefinition` migrates older schema versions to the current one. A newer, unknown schema version is rejected rather than parsed down-level.

## Bridge security

The bridge (`fmBridgeServer`) is started by **FileMaker: Start FM Web Preview Server**. It:

- binds to `127.0.0.1` on a random port and rejects non-loopback peers;
- requires a trusted workspace;
- requires a 256-bit per-session token in the `X-FM-Bridge-Token` header, generated when the bridge starts and discarded when it stops, and compares it in constant time;
- accepts only `http://localhost:3000` and `http://127.0.0.1:3000` origins and JSON `POST` requests to `/fm/*` with validated payloads;
- caps the request body at 1 MB and applies a token-bucket rate limit and a per-session request budget (User-only settings `filemaker.fmWeb.bridge.rateLimitPerSecond`, `filemaker.fmWeb.bridge.rateLimitBurst` and `filemaker.fmWeb.bridge.requestBudget`; workspace values are ignored; throttled requests get HTTP 429 with `Retry-After`);
- serves only the active connection and rejects a request that names another profile;
- applies the user's own limits to changes: record changes (edit, create, delete) are refused in offline mode, when `filemaker.features.recordEdit.enabled` is off, and when the enterprise role or `disabledFeatures` disallow `writeOperations` or `recordEdit`; script runs are refused in offline mode, when `filemaker.features.scriptRunner.enabled` is off, and when they disallow `scriptRunner`.

The bridge never returns secrets. Its token stays in extension-host memory and the private server's `FMWEB_BRIDGE_TOKEN` environment variable. It is never a `NEXT_PUBLIC_` value or sent to browser JavaScript. The browser calls `/api/bridge/<route>`; that route checks the private session cookie, Host and exact Origin before adding the token. It does not forward browser credentials or upstream headers. Record context and found-set IDs stay in session storage, without credentials.

The preview app binds only to `127.0.0.1:3000`. VS Code opens a private launch link valid for two minutes. Redeeming it once sets an HttpOnly, SameSite=Strict session cookie and redirects to `/` without the code. A private `launch-used` file prevents reuse across workers. Pages and assets need the cookie; the bridge route checks it independently. Only `127.0.0.1:3000` and `localhost:3000` Host values are accepted. Restarting invalidates the old launch and session. A busy port is an error; it does not open the service already using that port. The private preview server checks the cookie before Next.js development endpoints, including live reload. Keep launch links private; software running as you, administrators and downloaded packages remain outside this protection.

Before installing or starting, a VS Code dialog describes the commands and lists edited or added runtime files that will be ignored. The preview runs a clean private temporary copy of the shipped template and generated layouts. Your `.npmrc`, `.env*` overrides, custom runtime files, lockfiles, `node_modules` and build output are left alone and not used. A layout with an edited or linked generated file is skipped with a warning. Starting does not delete your files.

Installation uses `npm install --ignore-scripts --no-audit --no-fund` against `registry.npmjs.org`, with separate empty user/global configuration, an explicit prefix, a private npm cache and a limited environment. The template dev script runs with npm pre/post scripts disabled. Your npm configuration is left unchanged; proxy variables and `NODE_EXTRA_CA_CERTS` pass through for company networks. **Known limit:** `npm install` resolves package versions at each start; the private preview does not reuse a workspace lockfile. No install scripts run; a failed install stops startup.

Only **FileMaker: Generate FM Web Next.js App** offers **Regenerate from template**, with a modal naming exactly which files or folders (including their contents) will be deleted. Confirm to delete those names; cancel to keep them. Otherwise generation refreshes recognized untouched files and warns about edited or linked files it keeps.

Before every script run from Layout Mode or a preview button, VS Code shows the script, layout, escaped parameter, its length and connection host. Hidden characters are visible escapes; a value too long to display in full is refused. Only one preview script prompt can be open, with a five-second cooldown after closing. Cancelling a script prompt runs no script. Cancelling preview startup clears its saved bridge address and token while preserving unrelated `.env` lines. Script names and parameters are sent exactly as supplied. Link actions accept only HTTP and HTTPS.

Private temporary folders contain a `.fmweb-preview-owner` marker naming the owning extension-host process. Cancellation or shutdown stops the process tree and removes private files. Stale marked folders older than a day are removed only if their owning process no longer exists; an open window's folder is left alone. On Windows, the preview searches absolute PATH entries for `node.exe` and `node_modules\npm\bin\npm-cli.js` (the standard Node.js installer layout); these can be in separate entries. A version manager such as nvm-windows works only if its PATH entries expose both files in those locations; a non-standard npm location may produce **Could not find Node.js and npm on PATH**. On macOS and Linux, the preview runs `npm` from PATH. No command shell or console window opens. If startup says **Could not find Node.js and npm on PATH**, install Node.js with npm and restart VS Code. Cancellation also stops the Windows process tree.

These changes add no new network destinations: the preview still reaches the public npm registry for dependencies, the local bridge, and through it the configured FileMaker server or proxy. It does not send data to the extension authors.

## What the Marketplace build contains

Packaged VSIX builds now include the `runtime-next` and `shared` source templates under `dist/fmweb-template`, so **Start FM Web Preview Server** and **Generate FM Web Next.js App** do not require this repository checkout. Earlier builds may lack that kit; commands remain hidden when the installation has no complete template. Source development hosts prefer the repository source; installed extensions prefer their bundled kit. Existing edited files and symbolic links are still preserved and reported by generation. This is a local preview and editable app scaffold, not a production deployment service.

## Develop and test

```bash
npm ci                # repository root
npm run build
npm run typecheck
npm test
npm run lint
```

Press `F5` to open an Extension Development Host and start with **Create FM Web App**. The advanced FM Web commands remain available in the Command Palette: **Initialize FM Web Project**, **Select Active Profile**, **Sync FM Web Project Metadata**, **Open FM Web Layout Mode**, **Generate FM Web Next.js App**, **Generate FM Web Layout Page**, **Start FM Web Preview Server**.

## Event registration sample

In an installation with the bundled template, start the private FM Web preview and choose **Try the event registration sample** on its home page. The form reuses the shared field renderer and validates its input before sending and on the server. Use invented information: this sample acknowledges a synthetic submission and does not contact FileMaker or save a real submission.

The server accepts only the known sample form and its mapped fields, checks the preview session and exact Origin, and bounds the request to 32 KiB. A submission identifier prevents a repeated click from creating a second attempt in the same preview process. Accepted attempts replay their original receipt; an identifier reused with different values is refused. An uncertain result locks further submission and is never retried automatically. This is process-local preview behavior, not persistent or distributed duplicate protection; restarting the preview clears it.

The sample intake files are editable scaffolding in a generated app. Generation preserves existing copies; it does not overwrite your custom intake pages or handlers. Private preview startup continues to use a fresh copy of the shipped template. This sample is not a public deployment or an independent FileMaker backend.

### Build a Portal actions

Run **FileMaker: Build a Portal** in a trusted workspace and pick the starter that names your app. **Create or resume the app** and **Edit form and exact field mappings** open the form editor. A new app can start with sample fields. Choose **Save app** to write its definition and layout under `.fmweb/intakes/` and `.fmweb/layouts/`.

- **Preview saved portal** opens a private preview for the selected form. The confirmation explains the dependency download and browser launch. The preview uses a validated snapshot of up to 50 forms and their layouts. Submit made-up details and restart the preview after edits. To test real submissions, choose **Save to FileMaker** in the form editor.
- **Export app scaffold** builds the app and copies validated forms and layouts into `.fmweb/generated/intakes/` and `.fmweb/generated/intake-layouts/`. It asks before overwriting changed copies. Skipping a copy keeps its previous content. Cancelling the data export preserves the existing exported files. When you remove a saved form, generation removes its old exported copy if it is a valid export.
- **Prepare for publishing** builds the app, checks that the portal data export completed and writes `DEPLOY.md` and `.env.example`. Follow the deployment guide to publish the portal.
- **Promote a prepared release** (in 1.13.0) copies one environment's active version to another destination.
- **Roll back a release** (in 1.13.0) restores a destination's previous activation, including the saved form and layout files.
- **Open the saved definition file** opens the form JSON for inspection or repair, even when it is invalid. Preserve the stable input IDs and the exact FileMaker field names, including spaces and case.
- **Open source layout** opens Layout Mode. If the layout JSON needs repair or migration, this action opens the file. Keep the same layout ID when you migrate it.

The form definition uses `environmentId: "sample"` and carries no connection credentials. Real writes use the connection you approve in the private preview or the account you set on the publishing host.

### Related rows on a form

A FileMaker portal holds related rows, such as a contact’s phone numbers or addresses.
In the form editor, include a portal and choose its writable fields. Visitors can add
and remove rows. A form allows up to five groups, 1–10 fields per group, a minimum of
0–10 rows and a maximum of 1–20 rows (five by default). Blank rows do not count toward the minimum or maximum.
The server checks required fields, types, lengths and allowed choices: FileMaker can
store a value outside its value list. The parent and its rows are saved in one create
request. The account needs permission to create records in each related table as well
as the parent table. FileMaker preview saves need a direct Data API connection.
Staff can see the mapped rows and their record IDs but cannot edit related rows yet.
Public record pages do not show related rows.
