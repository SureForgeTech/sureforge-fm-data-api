# FileMaker Data API Tools

[![Marketplace version](https://vsmarketplacebadges.dev/version/SureForgeTech.filemaker-data-api-tools.svg)](https://marketplace.visualstudio.com/items?itemName=SureForgeTech.filemaker-data-api-tools) [![Last commit](https://img.shields.io/github/last-commit/SureForgeTech/sureforge-fm-data-api)](https://github.com/SureForgeTech/sureforge-fm-data-api/commits/main) [![License: Apache-2.0](https://img.shields.io/github/license/SureForgeTech/sureforge-fm-data-api)](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/LICENSE)

Build, test and publish web portals for FileMaker from VS Code. The extension works alongside Claris's Agentic Development Kit (ADK) through the project folder. The steps follow [Claris's ADK help](https://help.claris.com/en/agentic-development-kit-help/content/index.html); Claris describes ADK as pre-release software. Reading ADK projects and adding guidance to their `AGENTS.md` were tried with ADK 0.18.0 and FileMaker Pro 26.1.2 on 2026-12-07. [The path to a FileMaker web portal](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/WEB_PORTAL_PATH.md)

It talks to FileMaker Server through the **FileMaker Data API**, the web connection FileMaker Server offers to other programs. It is free, open source and collects no telemetry.

## What you can do

If a command is missing from the Command Palette, look under **Advanced Tools** in **FileMaker: Start Here**, or turn on `filemaker.advanced.powerUserMode` in Settings.

- **Build a web form** from your FileMaker fields or start with one of twelve ready-made templates.
- **Preview it privately** in your browser, with sample data or saving real records to FileMaker.
- **Publish it as a small web app** that keeps working when VS Code is closed, with a signed-in area where your staff review the submissions.
- **Find, view and edit records** with a visual query builder and record editor.
- **Run scripts, export and update in bulk, track schema changes** and generate TypeScript code for your own apps.
- **Let AI tools read your database**, if you switch them on. They are off by default.

![The connection wizard and a find request in Query Builder](docs/marketplace/connection-wizard.gif)

## Get started in 5 steps

1. **Install.** In VS Code, open the Extensions view, search for **FileMaker Data API Tools** (publisher SureForgeTech) and select **Install**.
2. **Open a folder.** Open a folder in VS Code and trust it when VS Code asks. Saved work goes in this folder.
3. **Connect.** Enter your server address, account and password on the **Connect to FileMaker** screen. Select **Find my files**, pick a file and select **Connect**. The screen opens the first time you use the extension; later, run **FileMaker: Add Connection Profile**. By default, the password is saved through VS Code’s secure storage. The optional workspace fallback is off by default.
4. **Look at your data.** Run **FileMaker: Open Query Builder**, pick a layout, type what you are looking for and run the find.
5. **Make a web form.** Under **Build a Web App** in **Start Here**, choose **Create FM Web App**. Pick a starter, choose **Try sample fields**, then choose **Save and preview sample** to try it in your browser. You can also run **FileMaker: Create FM Web App** directly.

No server yet? **Try sample fields** in step 5 works without a connection. For a guided tour, run **FileMaker: Open Getting Started Walkthrough**.

## In 1.14.0

Published bundles ship with a verified npm lockfile and a Node 22 Dockerfile. Forms can branch by answer, staff can edit selected fields in a grid, and submission receipts survive restarts. [Upgrading from 1.13.0 to 1.14.0](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md#upgrading-from-1130-to-1140)

**Twelve templates.** Run **FileMaker: Choose a Template** to see them all. Pick one, choose your layout, and check the fields the extension suggests for each question. Or try any of them with sample data, no server needed. Each one has a page for visitors and a private staff area, and works on a phone.

| For                 | Templates                                                                               |
| ------------------- | --------------------------------------------------------------------------------------- |
| Requests            | Contact Form, Service Inquiry, Support Ticket, Feedback or Request Form, Suggestion Box |
| Events and bookings | Event Registration, RSVP, Appointment Request                                           |
| People              | Application, Membership Sign-up, Directory                                              |
| Work                | Project Tracker                                                                         |

**Map a sample to FileMaker.** Choose **Choose FileMaker fields** and review the inputs, choices, conditions and steps that will change before you choose **Open draft**. In the draft, record pages, related rows, confirmation email and the after-submit script start turned off. Review and save the draft before preparing to publish.

### Publish a generated portal

Run **FileMaker: Publish Your Portal** to put a saved portal on your own Linux server with HTTPS, or to download everything as a ZIP. It checks the site at the end, and you can publish again or undo. [Publish your portal](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/PUBLISHING.md)

To run it another way, prepare the files and host them yourself:

1. Run **FileMaker: Build a Portal**, select your starter and choose **Prepare for publishing**. Review the exact FileMaker layout and field mappings for every bundled form and choose **Approve FileMaker mappings**. Saved samples must be mapped to FileMaker fields first.
2. Copy the entire active bundle from the folder the wizard reports. Use `.fmweb/deploy/default/` for a project without named environments or `.fmweb/deploy/<environment-id>/` for a named destination. Keep `runtime-next` (including `shared`), `intakes`, `intake-layouts`, `portal.meta.json`, `deployment.json`, `DEPLOY.md` and `.env.example` together.
3. Follow the copied `DEPLOY.md`. Use the supplied Dockerfile or build on a Node.js host with the supplied npm lockfile. Set the FileMaker connection on the host, keep the private receipt directory across deploys and put an HTTPS reverse proxy in front of the app.
4. After startup, request `GET /api/health` at the portal’s public URL. Check for HTTP 200 and compare the running version with the copied `portal.meta.json`. Verify a submission separately. After **Promote a prepared release** or **Roll back a release**, copy the newly active bundle, rebuild, restart and repeat the checks.

[Hosting and FileMaker permissions](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/WEB_PORTAL_PATH.md) · [Local portal releases](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/FM_WEB.md#local-portal-releases)

## New in 1.12.1

Starting connection setup from a Claris ADK project leaves the account name empty. Use a separate FileMaker account with the `fmrest` privilege and only the access the portal needs. [Upgrade notes for 1.12.1](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md#upgrading-from-1120-to-1121)

## New in 1.12.0

- Web forms keep FileMaker radio buttons, checkbox sets and date pickers. Concealed fields become masked inputs.
- Collect related rows, such as phone numbers and email addresses, and save them with the parent record. Staff can view the rows.
- Staff can edit and clear dates; record pages and staff exports show dates in year-month-day order.
- Published forms keep taking submissions after 1,000, with many connection, editing and publishing fixes.
- Open the Web Portal Guide from the extension for help with setup and publishing.

For an existing published portal, regenerate and redeploy to get template 27. Read [Upgrading from 1.11.0 to 1.12.0](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md#upgrading-from-1110-to-1120) first.

## New in 1.11.0: web portals

Version 1.11.0 turns a form into a complete small web app, called an FM Web portal.

**Build the form.** In **FileMaker: Create FM Web App**, start from a starter or pick fields from one of your layouts. In the form editor you can:

- split a long form into **pages**; visitors move on only when a page is filled in correctly, and going back keeps their answers;
- show a field **only when another answer matches** a value you set;
- ask for a **file**, saved into a FileMaker container field (a field that holds a file or picture); you set the largest size and the file types allowed;
- send a **confirmation email** to the address the visitor typed, with your own subject and message;
- run **one approved FileMaker script** after each submission, on the record just created.

**Save or preview it.** **Save app** writes the form and layout to your workspace. **Save and preview sample** opens the form in your browser with invented data. Choose **Save to FileMaker** and confirm the connection, database and layout to save real records instead. The preview shows a confirmation email rather than sending it, and does not upload files.

**Export a scaffold.** In 1.13.0, choose **Advanced tools → Save and export app** to save and generate locally. **Export app scaffold** in **FileMaker: Build a Portal** generates from saved forms and layouts. To deploy, follow [Publish a generated portal](#publish-a-generated-portal).

**Review submissions.** Your staff sign in to the portal's staff area to:

- list submissions and edit one; if someone else changed the record first, the save is refused instead of overwriting their work;
- move records between columns on a **status board**, grouped by a field you choose;
- **export** the submissions as a CSV file;
- use **several staff accounts**, each set to view only or view and edit.

**Show records.** A portal can also have a list page and a detail page over the fields the form allows. You choose whether anyone with the link can see them or only signed-in staff. Uploaded files are never shown on a public page.

Also new: the generated TypeScript client can upload a file to a container field and download one, and the **Record Viewer** can save a container field's file to a folder you choose.

See [FM Web](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/FM_WEB.md#create-fm-web-app) and the User Guide's [Build a web form and publish it](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/USER_GUIDE.md#build-a-web-form-and-publish-it) for the full walk-through.

![Layout Mode with six fields placed on a layout](docs/marketplace/layout-mode.png)

For finer control of the page layout, **FileMaker: Open FM Web Layout Mode** places fields from a layout on a canvas, with standard sizes, spacing and starter templates.

## Find and edit records

![The query builder on the Contacts layout: field pickers, a populated find request and a preview of the matching rows](docs/marketplace/query-builder-hero.png)

- **Query Builder**: pick fields, type criteria, sort, page through the results, save the query or export it. You can also edit the find request as JSON (the text format the Data API uses).
- **Record Editor and Record Viewer**: see the fields your account can read, preview a change before it is sent, and never save over a record someone else changed. When FileMaker reports field details, calculation, summary and container fields are read-only; use **FileMaker: Upload to Container** for files.
- **Create and delete**: **FileMaker: Create Record** and **FileMaker: Delete Record**, which asks you to confirm.

![The query builder: a find on the Contacts layout with sort, paging and results](docs/marketplace/query-builder.png)

![The record editor with the fields of one record](docs/marketplace/record-editor.png)

## Browse your database

![The FileMaker sidebar: layouts, fields and the Layout Inspector](docs/marketplace/explorer.png)

The FileMaker sidebar lists your connections, layouts, fields, saved queries and schema snapshots. The Layout Inspector shows one layout in detail. Names are used exactly as FileMaker spells them.

![The connection wizard filled in with example values](docs/marketplace/connection-setup.png)

The connection wizard connects directly to the server or through your own proxy. If your server uses FileMaker's default certificate or a company certificate, the wizard shows it and lets you trust exactly that one. A different certificate later is refused before your password is sent. Trouble connecting? Run **FileMaker: Diagnose Connection**.

## Scripts, bulk work and code

- **Run scripts** with a parameter in **FileMaker: Open Script Runner** and see the result.
- **Bulk export** a find to CSV or JSONL with **FileMaker: Batch Export (Find)**. **Bulk update** from a CSV or JSON file with **FileMaker: Batch Update from CSV/JSON**, always with a dry run first that changes nothing.
- **Copy a request as code**: **FileMaker: Copy Request as Code…** gives you curl, `fetch()`, a `.http` file, a Postman collection or TypeScript. Passwords and session tokens are never copied.
- **Generate code**: **FileMaker: Generate Types for Layout** writes TypeScript types for a layout, and **FileMaker: Generate TypeScript Client** writes a ready-made client for your own web apps.

![The Copy request menu: curl, fetch(), .http, Postman and TypeScript](docs/marketplace/copy-as-code.png)

## Track schema changes

**FileMaker: Capture Schema Snapshot** saves a copy of your layouts' fields. **FileMaker: Diff Schema Snapshots** shows which fields were added, removed or changed, and **FileMaker: Compare Environments** compares, for example, a test server with a live one.

![Schema Diff after a field was added and another removed](docs/marketplace/schema-diff.png)

## AI tools (off by default)

Switch them on with `filemaker.ai.enabled` in your **user** settings (a project's settings cannot switch them on), then choose a connection with **FileMaker: Set AI Access for Connection**. AI tools in VS Code, such as Copilot agent mode, can then list layouts and scripts, find and read records, and explain FileMaker error codes.

- **Read first.** Changing records needs `filemaker.ai.allowWrites`; running scripts needs `filemaker.ai.allowScripts` and a list of approved scripts in `filemaker.ai.scriptAllowlist`.
- **You approve.** Every change opens a dialog you must accept, one record at a time. AI tools cannot delete records; use **FileMaker: Delete Record** yourself.
- **Limits and a kill switch.** Reads and writes are capped per minute and per session. One click in the status bar switches everything off, and **FileMaker: Show AI Activity** lists what was done.
- **Your data goes to the AI provider.** Whatever the tools read is sent to the AI model you chose. Use a FileMaker account with a read-only privilege set; it is the one limit that holds whatever the AI does.

Ask `@filemaker` in VS Code's Chat view to list layouts, describe one, find records or explain an error, read only.

![@filemaker in the Chat view answering a find](docs/marketplace/chat-participant.png)

This screenshot was made with a stand-in language model; the records come from the extension.

**Claude Code, Cursor and other tools outside VS Code** can use the same tools, with the same limits and approvals. Run **FileMaker: Start/Stop AI Server for External Tools**, then **FileMaker: Copy MCP Config for Claude Code / Cursor** and paste the result into your tool's settings. This needs Node.js 18 or newer and works in local VS Code windows only.

**FileMaker: Write AI Context** writes a short local file of your layout, field and script names, so AI coding tools use the real names. It does not need AI tools switched on.

Details: [Using AI with FileMaker](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/USER_GUIDE.md#using-ai-with-filemaker) and [Data handling](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/docs/DATA_HANDLING.md).

## Requirements

- **FileMaker Server** with the Data API switched on, reachable over HTTPS.
- A **FileMaker account** whose privilege set has the `fmrest` extended privilege ("Access via FileMaker Data API").
- A server certificate your computer trusts, or one you choose to trust in the connection wizard.
- **VS Code 1.96 or newer** on macOS, Windows or Linux, with a folder open. Browser-only VS Code (such as github.dev) is not supported.
- For web forms: Node.js with npm on your computer for the preview (it uses port 3000), and a web host that runs Node.js 20.9 or later behind HTTPS to publish.

**Not supported:** FileMaker Cloud sign-in with a Claris ID is not supported yet.

## What's tested

We tested an event registration portal over HTTPS against FileMaker Server, including submission, staff readback, redeploy and rollback. The desktop suite also covers setup through a saved submission. [Test results and coverage](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md#release-1140-validation)

## Help us test on your server

Use a FileMaker test file with disposable data. You can start in VS Code without cloning the repository.

1. Run **FileMaker: Test My Server** and choose **Run read-only test**. Choose **Copy report with server address hidden**.
2. Build a form from your test file. Choose **Save to FileMaker** and submit one test record. Publish to a test web host if you can. [The path to a FileMaker web portal](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/WEB_PORTAL_PATH.md)
3. If you develop the extension, run `npm run real:check -w extension`. [Set up the developer checks](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md#run-the-developer-checks)

Share what you tried, the results, the FileMaker Server version, operating system and host type. Hide server names and keep passwords and customer data out of the report. [Share a test report](https://github.com/SureForgeTech/sureforge-fm-data-api/issues/new?template=real-server-report.yml)

## Privacy and safety

- **Passwords stay in your keychain.** By default, passwords, API keys and session tokens are kept in your operating system's keychain and never written to settings or logs. If the keychain is not available, the `filemaker.secrets.fallback` setting can allow a lightly disguised copy in the workspace instead; it is off unless you turn it on.
- **No telemetry, no account.** Nothing is sent to us. The extension talks to your FileMaker server or your proxy; to an AI provider only if you switch AI on; and, when you preview a web form, to the public npm registry to download the form app's packages.
- **A published portal keeps the FileMaker password on the server.** Visitors' browsers never see it, and a visitor cannot ask for fields or records the form does not allow.
- **Untrusted folders are read only.** In a folder you have not trusted, you can browse and run finds, but editing, scripts, bulk updates and writing files are off.
- **Risky actions ask first**, and a save never overwrites a record someone else changed.

Read the [security overview](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/docs/security.md), [data handling](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/docs/DATA_HANDLING.md) and the [privacy policy](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/PRIVACY.md). To report a security problem, follow the [security policy](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/SECURITY.md).

## Upgrading

Your connections, saved queries and settings carry over. Read the [upgrade notes](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/UPGRADE.md) for what changed between versions. To install an older version, use **Install Specific Version...** in the Extensions view, or download a VSIX file (the extension's install package) from the [GitHub releases](https://github.com/SureForgeTech/sureforge-fm-data-api/releases) and run **Extensions: Install from VSIX...**.

## Common commands

| Command                                 | Purpose                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------- |
| `FileMaker: Add Connection Profile`     | Create a direct or proxy connection                                                 |
| `FileMaker: Connect`                    | Start a session with a saved profile                                                |
| `FileMaker: Open Query Builder`         | Build and run find requests                                                         |
| `FileMaker: Open Record Editor`         | Edit a record                                                                       |
| `FileMaker: Create Record`              | Create a record on a layout                                                         |
| `FileMaker: Delete Record`              | Delete a record, with confirmation                                                  |
| `FileMaker: Open Script Runner`         | Run a script with a parameter                                                       |
| `FileMaker: Copy Request as Code…`      | Copy a Data API request as curl, fetch(), .http, Postman or TypeScript              |
| `FileMaker: Publish Your Portal`        | Put a portal on your server, or download it as a ZIP                                |
| `FileMaker: Capture Schema Snapshot`    | Save layout metadata for later diffing                                              |
| `FileMaker: Diff Schema Snapshots`      | Compare two snapshots                                                               |
| `FileMaker: Generate Types for Layout`  | Write a TypeScript interface for a layout                                           |
| `FileMaker: Batch Export (Find)`        | Export JSONL or CSV from a find                                                     |
| `FileMaker: Batch Update from CSV/JSON` | Update many records, dry run first                                                  |
| `FileMaker: Write AI Context`           | Write layout, field and script names for AI tools                                   |
| `FileMaker: About / Show Version`       | Show the extension, build and VS Code versions; copy them for a bug report          |
| `FileMaker: Show Effective Settings`    | See which User or Workspace value is in effect and why a workspace value is ignored |
| `FileMaker: Show Diagnostics`           | Open a redacted report for bug reports                                              |

## Documentation

| I want to...                          | Read                                                                                                                                                                                                                                |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read the full manual                  | [User Guide](https://sureforgetech.github.io/sureforge-fm-data-api/guide/) (also [on GitHub](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/USER_GUIDE.md), or run **FileMaker: Open User Guide**) |
| Browse the website                    | [Documentation home](https://sureforgetech.github.io/sureforge-fm-data-api/)                                                                                                                                                        |
| See what changed                      | [Changelog by version](https://sureforgetech.github.io/sureforge-fm-data-api/changelog/) and [upgrade notes](https://sureforgetech.github.io/sureforge-fm-data-api/upgrade/)                                                        |
| Check supported versions              | [Compatibility](https://sureforgetech.github.io/sureforge-fm-data-api/guide/compatibility/)                                                                                                                                         |
| Report a problem or ask for a feature | [Report a bug or request a feature](https://github.com/SureForgeTech/sureforge-fm-data-api/issues)                                                                                                                                  |
| Help with the project                 | [Contributing](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/CONTRIBUTING.md) and [architecture](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/ARCHITECTURE.md)           |

More about the product: [SureForge FM Data API product page](https://sureforgetech.com/products/sureforge-fm-data-api/).

## Optional FileMaker consulting

The extension is free to use. If you want help adding AI to FileMaker, moving off Claris Studio, or refreshing an existing FileMaker system, [ABD Enterprises](https://abdenterprises.com) offers a $500 consultation with a written proposal covering scope, plan, timeline, and cost. Custom development is $125 per hour after the scope is agreed.

[See the current offer](https://abdenterprises.com/index.html#consultation) or [contact Alan](https://abdenterprises.com/index.html#contact).

## License

[Apache-2.0](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/LICENSE). The licenses of third-party packages bundled into the extension are in [THIRD_PARTY_NOTICES.txt](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/THIRD_PARTY_NOTICES.txt).

## Trademarks

Claris and FileMaker are trademarks of Claris International Inc., registered in the U.S. and other countries. This extension is independent and is not affiliated with or endorsed by Claris.
