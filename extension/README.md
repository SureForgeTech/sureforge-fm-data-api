# FileMaker Data API Tools

[![Marketplace version](https://vsmarketplacebadges.dev/version/SureForgeTech.filemaker-data-api-tools.svg)](https://marketplace.visualstudio.com/items?itemName=SureForgeTech.filemaker-data-api-tools) [![Last commit](https://img.shields.io/github/last-commit/SureForgeTech/sureforge-fm-data-api)](https://github.com/SureForgeTech/sureforge-fm-data-api/commits/main) [![License: Apache-2.0](https://img.shields.io/github/license/SureForgeTech/sureforge-fm-data-api)](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/LICENSE)

**Put your FileMaker database online.** Connect to FileMaker Server, choose a template and publish a web portal to your own server. You do not have to write code.

Free and open source. No account and no tracking.

![Templates to choose from, each with a picture](docs/marketplace/templates.png)

> **Moving off Claris Studio?** It shuts down on March 15, 2027. [What you can rebuild here, what you cannot, and how to move](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/MOVING_FROM_CLARIS_STUDIO.md)

## From install to a working website

### 1. Connect

Enter your server address, account and password. Select **Find my files** and pick one. If something is wrong, the message says what to change in FileMaker.

![The connection screen with the files found on the server](docs/marketplace/connection-setup.png)

### 2. Choose a template

Pick one of fourteen templates and one of your layouts. The extension suggests a FileMaker field for each question, and you check the matches.

![Template questions matched to FileMaker fields](docs/marketplace/template-match.png)

### 3. Try it

Preview the form in your browser. Send a test record and find it in FileMaker.

![An event form on a phone, a searchable directory and a staff board, with sample data](docs/marketplace/portal-pages.png)

### 4. Publish

Select **Publish…** and choose where it goes:

- **New server on DigitalOcean.** No server yet? The extension shows DigitalOcean's prices and creates one in your account after you agree. Not yet tested with a live account.
- **My server.** The extension sends the website to your Linux server at Amazon, Azure, DigitalOcean or elsewhere, turns on HTTPS and checks that it works. You can publish again or undo.
- **Download a ZIP.** You get everything needed to run it, with instructions for your IT team.

[What you need to publish](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/PUBLISHING.md)

**No server yet?** Choose **Try a sample form** on the connection screen. It uses made-up data.

## What your website can do

- **Forms** with several steps, questions that appear only when needed, choices from your FileMaker value lists and file uploads. If you host the ZIP yourself, visitors can also get a confirmation email.
- **Public pages** with a searchable list and a page for each record. You choose which fields appear.
- **A staff area** with a list, an editable grid, a status board, a dashboard, a timeline and CSV download. **My server** sets up one staff account. If you host the ZIP yourself, you can add more, each to view only or view and edit.
- **Related records**, such as several phone numbers for one contact, saved with the main record.
- **Your FileMaker scripts**: run one you approve after each submission.
- **Embedding** a form in a website you already have.

The FileMaker password stays on the server. Visitors never see it, and cannot ask for fields you did not include. If two people edit the same record, the second save is refused instead of overwriting the first.

## Want help?

[ABD Enterprises](https://abdenterprises.com) makes this extension and builds FileMaker solutions. We can connect it to your file, build your portal, publish it, or move you off Claris Studio.

It starts with a $500 consultation and a written proposal covering scope, plan, timeline and cost. Development is $125 per hour after the scope is agreed. The extension stays free either way.

[See the current offer](https://abdenterprises.com/index.html#consultation) or [contact Alan](https://abdenterprises.com/index.html#contact).

## More tools for FileMaker developers

If a command is missing from the Command Palette, look under **Advanced Tools** in **FileMaker: Start Here**, or turn on `filemaker.advanced.powerUserMode` in Settings.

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

## Connect your way

The connection screen connects directly to the server or through your own proxy. If your server uses FileMaker's default certificate or a company certificate, the screen shows it and lets you trust exactly that one. A different certificate later is refused before your password is sent. Trouble connecting? Run **FileMaker: Diagnose Connection**.

## Scripts, bulk work and code

- **Run scripts** with a parameter in **FileMaker: Open Script Runner** and see the result.
- **Bulk export** a find to CSV or JSONL with **FileMaker: Batch Export (Find)**. **Bulk update** from a CSV or JSON file with **FileMaker: Batch Update from CSV/JSON**, always with a dry run first that changes nothing.
- **Copy a request as code**: **FileMaker: Copy Request as Code…** gives you curl, `fetch()`, a `.http` file, a Postman collection or TypeScript. Passwords and session tokens are never copied.
- **Generate code**: **FileMaker: Generate Types for Layout** writes TypeScript types for a layout, and **FileMaker: Generate TypeScript Client** writes a ready-made client for your own web apps.

![The Copy request menu: curl, fetch(), .http, Postman and TypeScript](docs/marketplace/copy-as-code.png)

![Layout Mode with six fields placed on a layout](docs/marketplace/layout-mode.png)

For finer control of the page layout, **FileMaker: Open FM Web Layout Mode** places fields from a layout on a canvas, with standard sizes, spacing and starter templates.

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
- A server certificate your computer trusts, or one you choose to trust on the connection screen.
- **VS Code 1.96 or newer** on macOS, Windows or Linux, with a folder open. Browser-only VS Code (such as github.dev) is not supported.
- **To preview a website:** Node.js 20.9 or newer with npm on your computer.
- **To publish:** a Linux server with Docker, or a host that runs Node.js.

**Not supported:** FileMaker Cloud sign-in with a Claris ID is not supported yet.

## What's tested

- **Real FileMaker Server:** version 1.16.0 passed 27 of 27 client checks and 14 of 14 publishing steps, recorded on December 27, 2026, covering the staff calendar, leaving an answer out, and the account checklist. The new VS Code screens were not tried there. The changes in 1.17.0 were tested with a mock FileMaker server only; 1.17.0 itself has not been tried on a real FileMaker Server. Version 1.15.1 signed in, listed layouts and read records. Version 1.15.0 read, added, edited and deleted records, and published Contact Form and saved one submission. The other templates were not tried there. Version 1.14.0 was tested with an event registration portal over HTTPS, including submissions, the staff area, a new version and going back to the old one.
- **Real VS Code with a stand-in FileMaker Server:** the full set of screens, on every release.
- **Publish to my server:** a throwaway Linux server on our own computer. Amazon, Azure and DigitalOcean servers have not been tested yet.

[Test results and coverage](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md)

## Help us test on your server

Use a FileMaker test file with disposable data. You can start in VS Code without cloning the repository.

1. Run **FileMaker: Test My Server** and choose **Run read-only test**. Choose **Copy report with server address hidden**.
2. Build a form from your test file. Choose **Save to FileMaker** and submit one test record. Publish to a test web host if you can. [The path to a FileMaker web portal](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/WEB_PORTAL_PATH.md)
3. If you develop the extension, run `npm run real:check -w extension`. [Set up the developer checks](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/COMPATIBILITY.md#run-the-developer-checks)

Share what you tried, the results, the FileMaker Server version, operating system and host type. Hide server names and keep passwords and customer data out of the report. [Share a test report](https://github.com/SureForgeTech/sureforge-fm-data-api/issues/new?template=real-server-report.yml)

## Privacy and safety

- **Passwords stay in your keychain.** By default, passwords, API keys and session tokens are kept in your operating system's keychain and never written to settings or logs. If the keychain is not available, the `filemaker.secrets.fallback` setting can allow a lightly disguised copy in the workspace instead; it is off unless you turn it on.
- **No telemetry, no account.** Nothing is sent to us. The extension talks to your FileMaker server or your proxy; to an AI provider only if you switch AI on; when you preview a web form, to the public npm registry to download the form app's packages; and, when you publish, to the server you choose and the website on it, and to DigitalOcean if you create a server there.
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
| Move off Claris Studio                | [Moving from Claris Studio](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/MOVING_FROM_CLARIS_STUDIO.md)                                                                                           |
| Publish a portal                      | [Publish your portal](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/PUBLISHING.md)                                                                                                                |
| Work alongside Claris ADK             | [The path to a FileMaker web portal](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/WEB_PORTAL_PATH.md)                                                                                            |
| See what changed                      | [Changelog by version](https://sureforgetech.github.io/sureforge-fm-data-api/changelog/) and [upgrade notes](https://sureforgetech.github.io/sureforge-fm-data-api/upgrade/)                                                        |
| Check supported versions              | [Compatibility](https://sureforgetech.github.io/sureforge-fm-data-api/guide/compatibility/)                                                                                                                                         |
| Report a problem or ask for a feature | [Report a bug or request a feature](https://github.com/SureForgeTech/sureforge-fm-data-api/issues)                                                                                                                                  |
| Help with the project                 | [Contributing](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/CONTRIBUTING.md) and [architecture](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/ARCHITECTURE.md)           |

More about the product: [SureForge FM Data API product page](https://sureforgetech.com/products/sureforge-fm-data-api/).

## License

[Apache-2.0](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/LICENSE). The licenses of third-party packages bundled into the extension are in [THIRD_PARTY_NOTICES.txt](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/THIRD_PARTY_NOTICES.txt).

## Trademarks

Claris and FileMaker are trademarks of Claris International Inc., registered in the U.S. and other countries. This extension is independent and is not affiliated with or endorsed by Claris.
