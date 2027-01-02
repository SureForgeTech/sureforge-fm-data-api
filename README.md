# FileMaker Data API Tools for VS Code

[![Marketplace version](https://vsmarketplacebadges.dev/version/SureForgeTech.filemaker-data-api-tools.svg)](https://marketplace.visualstudio.com/items?itemName=SureForgeTech.filemaker-data-api-tools) [![Marketplace installs](https://vsmarketplacebadges.dev/installs/SureForgeTech.filemaker-data-api-tools.svg)](https://marketplace.visualstudio.com/items?itemName=SureForgeTech.filemaker-data-api-tools) [![License: Apache-2.0](https://img.shields.io/github/license/SureForgeTech/sureforge-fm-data-api)](LICENSE)

Build, test and publish web portals for FileMaker with **FileMaker Data API Tools**, a free VS Code extension. It works alongside Claris's Agentic Development Kit (ADK) through the project folder. The steps follow [Claris's ADK help](https://help.claris.com/en/agentic-development-kit-help/content/index.html); Claris describes ADK as pre-release software. Reading ADK projects and adding guidance to their `AGENTS.md` were tried with ADK 0.18.0 and FileMaker Pro 26.1.2 on 2026-12-07. [The path to a FileMaker web portal](extension/docs/WEB_PORTAL_PATH.md)

With the extension you can:

- build a web form from your FileMaker fields, preview it, and publish it as a small web app with a staff area for reviewing submissions;
- find, view and edit records, run scripts, export and update in bulk, and track schema changes;
- generate TypeScript code, and optionally let AI tools read your database (off by default).

It works with FileMaker Server through the Data API. FileMaker Cloud sign-in with a Claris ID is not supported.

## Install and use

**Version 1.17.0.** Connect to FileMaker in one screen, choose a template, and publish the website to your own Linux server or save it as a ZIP. [Release notes](extension/CHANGELOG.md#1170) · [Upgrade notes](extension/UPGRADE.md#upgrading-from-1160-to-1170)

- **Install** from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=SureForgeTech.filemaker-data-api-tools), or search for **FileMaker Data API Tools** (publisher SureForgeTech) in VS Code's Extensions view.
- **Start** with **FileMaker: Start Here** in VS Code. The connection screen opens the first time. Then use **Choose a Template** and **Publish Your Portal**, or try a template with sample data and no server.
- **Learn** from the [User Guide](extension/docs/USER_GUIDE.md) ([website version](https://sureforgetech.github.io/sureforge-fm-data-api/guide/)). The Marketplace page is [extension/README.md](extension/README.md).
- **Moving from Claris Studio?** [What you can rebuild, what you cannot, and the steps](extension/docs/MOVING_FROM_CLARIS_STUDIO.md)
- **What's tested.** Version 1.15.0 was tested on a real FileMaker Server: reading and changing records, then publishing Contact Form to a test Linux server and saving one submission. For 1.15.1, signing in and reading records were checked there again. Release 1.16.0 was tried on a real FileMaker Server, recorded on December 27, 2026: 27 of 27 client checks and 14 of 14 publishing steps, covering the staff calendar, leaving an answer out, and the account checklist. The new VS Code screens were not tried there. [Those results and coverage](extension/docs/COMPATIBILITY.md#release-1160-validation). The changes in 1.17.0 were tested with a mock FileMaker server only; 1.17.0 itself has not been tried on a real FileMaker Server. [Release 1.17.0 validation](extension/docs/COMPATIBILITY.md#release-1170-validation)

## Help us test on your server

Use a FileMaker test file with disposable data. You can start in VS Code without cloning the repository.

1. Run **FileMaker: Test My Server** and choose **Run read-only test**. Choose **Copy report with server address hidden**.
2. Build a form from your test file. Choose **Save to FileMaker** and submit one test record. Publish to a test web host if you can. [The path to a FileMaker web portal](extension/docs/WEB_PORTAL_PATH.md)
3. If you develop the extension, run `npm run real:check -w extension`. [Set up the developer checks](extension/docs/COMPATIBILITY.md#run-the-developer-checks)

Share what you tried, the results, the FileMaker Server version, operating system and host type. Hide server names and keep passwords and customer data out of the report. [Share a test report](https://github.com/SureForgeTech/sureforge-fm-data-api/issues/new?template=real-server-report.yml)

## Documentation

| I want to...                             | Read                                                                                                                                                                                                                                                  |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browse the website                       | [Documentation home](https://sureforgetech.github.io/sureforge-fm-data-api/), [User Guide](https://sureforgetech.github.io/sureforge-fm-data-api/guide/) and [Changelog by version](https://sureforgetech.github.io/sureforge-fm-data-api/changelog/) |
| Use the extension                        | [User Guide](extension/docs/USER_GUIDE.md)                                                                                                                                                                                                            |
| Build a web form or portal               | [The path to a FileMaker web portal](extension/docs/WEB_PORTAL_PATH.md), [FM Web guide](extension/docs/FM_WEB.md#create-fm-web-app)                                                                                                                   |
| Common questions                         | [FAQ](extension/docs/FAQ.md)                                                                                                                                                                                                                          |
| Fix a connection problem                 | [Troubleshooting](extension/docs/TROUBLESHOOTING.md)                                                                                                                                                                                                  |
| Get help or report a bug                 | [Support](SUPPORT.md)                                                                                                                                                                                                                                 |
| Check which FileMaker versions work      | [Compatibility](extension/docs/COMPATIBILITY.md)                                                                                                                                                                                                      |
| Upgrade between versions                 | [Upgrade notes](extension/UPGRADE.md) and the [Changelog](extension/CHANGELOG.md)                                                                                                                                                                     |
| Understand security and data handling    | [Security overview](docs/security.md), [Data handling](docs/DATA_HANDLING.md), [Privacy policy](PRIVACY.md)                                                                                                                                           |
| Report a vulnerability                   | [Security policy](SECURITY.md)                                                                                                                                                                                                                        |
| Contribute code or docs                  | [Contributing](extension/CONTRIBUTING.md), [Architecture](extension/ARCHITECTURE.md), [API reference](https://sureforgetech.github.io/sureforge-fm-data-api/api/)                                                                                     |
| Cut a release                            | [Release process](docs/RELEASE.md), [cadence](docs/RELEASE_CADENCE.md), [rollback](docs/ROLLBACK.md)                                                                                                                                                  |
| Read why the code is built the way it is | [Design decision records](docs/ADR/README.md)                                                                                                                                                                                                         |

## How the repository is laid out

| Folder          | What it holds                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `extension/`    | The VS Code extension itself, published as `SureForgeTech.filemaker-data-api-tools`.                                        |
| `shared/`       | Shared definitions and drawing code used by the extension and the two folders below.                                        |
| `designer-ui/`  | The Layout Mode screen, where you place fields on a page. It is built and copied into the extension.                        |
| `runtime-next/` | The starting point for the web apps the extension creates. The extension copies it into your project when you build a form. |
| `docs/`         | Notes for maintainers: security, data handling and releases.                                                                |
| `tools/`        | Release helpers.                                                                                                            |

## Build and test

You need Node.js 22 or newer.

```bash
npm ci
npm run build
npm test
```

Press `F5` in VS Code to open a test copy of VS Code with the extension loaded, then run **FileMaker: Add Connection Profile**. No FileMaker server? Run `npm run mock:server -w extension` and connect to the stand-in server described in [Contributing](extension/CONTRIBUTING.md).

Before you send a change, run the full set of checks:

```bash
npm ci
npm run lint
npm run format:check
npm run build -w shared
npm run typecheck
npm run mock:check -w extension
npm run test:coverage
npm run build
npm test -w designer-ui -w runtime-next
npm run package:check
```

`npm run build -w shared` comes before typecheck, mock:check and the tests because the extension imports `shared/dist`, which `npm ci` does not produce.

`npm run package:check` builds the extension's install file (a VSIX) into `artifacts/` and checks it; run `npm run build` first. The automated checks on GitHub also run `npm audit --omit=dev --audit-level=high` and a size check on that file. See [Contributing](extension/CONTRIBUTING.md) for the full checklist.

## Report a problem

- **Bugs and feature requests:** [open an issue](https://github.com/SureForgeTech/sureforge-fm-data-api/issues). [Support](SUPPORT.md) says what to include.
- **Security problems:** do not open a public issue. Follow the [security policy](SECURITY.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
