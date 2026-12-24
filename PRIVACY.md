# Privacy Policy

This policy covers the FileMaker Data API Tools extension for VS Code. It is written for the people who install it and for the teams that review it. The extension is a local tool: it has no account, no servers of its own, and no analytics.

## What the extension stores locally

Everything the extension keeps stays on your machine — in VS Code's own state, the operating system's keychain, the extension's storage folder, and files in your workspace:

- Connection profiles — profile name, username, server URL, database, API path, authentication mode, proxy endpoint, certificate settings (CA bundle path, pinned certificate) and whether the optional AI features are enabled for it — live in VS Code's extension state (`globalState`). Profile objects contain no passwords, session tokens or proxy API keys.
- Passwords, FileMaker session tokens and proxy API keys live in VS Code `SecretStorage`, which on desktop platforms is your operating system's keychain. If `SecretStorage` is unavailable and you explicitly configure the `filemaker.secrets.fallback` setting, secrets fall back to workspace state with obfuscation rather than encryption; the default is `vscode-only`.
- Saved queries, schema snapshots, environment sets, request history, dismissed notices and recent job summaries live in workspace state or workspace files, depending on the feature; plugin folder approvals live in extension state; and the offline metadata cache lives in workspace files (`.vscode/filemaker/offline-metadata/`). Saved queries are kept in VS Code's global state when `filemaker.savedQueries.scope` is `global`; changing that setting does not move queries you already saved.
- **Publish Your Portal** remembers the server and web address in extension state, keeps the staff password in `SecretStorage` and the server identities you accepted in the extension's storage folder. Creating a DigitalOcean server also makes an SSH key there. Its private half has no passphrase and is not sent anywhere. [Details](docs/DATA_HANDLING.md#data-inventory)
- Nothing is sent to the extension's authors: no telemetry, no usage data and no crash reports leave your machine. Locally, the extension does keep a bounded request history and a metrics record in workspace state, shown by `FileMaker: Show Request History` and `FileMaker: Open Diagnostics Dashboard`.

## What never leaves your machine

- FileMaker passwords and session tokens are sent only to the FileMaker server you configured — never to the extension's authors. The one exception is a portal you publish to your own web server (see [Publishing a portal](#publishing-a-portal)). Your proxy API key travels only to your own middleware (below).
- There is no analytics, no crash reporting, no advertising identifier and no account to sign in to.
- Logs, history and error details hide authorization headers, tokens and passwords.

## The proxy exception

In proxy mode you opt in to routing requests through your own middleware. The extension never sees the FileMaker credentials in this mode: your middleware authenticates with FileMaker on your behalf. What travels from the extension to your middleware is the request itself, the profile's connection details (profile id, database, server URL and API paths) and your proxy API key.

## Publishing a portal

These happen only when you use **Publish Your Portal**.

- **My server.** The extension sends the website to the Linux server you name, over SSH. It also sends the FileMaker account and password you enter for the website and a staff password it makes for you. They are saved there in a plain-text settings file that only your account on that server can read. The server gives your web address to Let's Encrypt or ZeroSSL to get its HTTPS certificate. [Where your passwords go](extension/docs/PUBLISHING.md#where-your-passwords-go)
- **New server on DigitalOcean.** The extension contacts DigitalOcean with the access token you enter. It asks for prices and locations. After you agree to a price, it reads the list of SSH keys in your account, adds the public half of a new key if it is missing, and sends the size and location you chose, your portal's web address as the server's name, and a setup script. It then asks for the new server's address until it is ready. The token is never saved. DigitalOcean's service is not sent your FileMaker password or records; the passwords above go to the server itself when you publish to it.
- **Download a ZIP.** The extension reads the layouts from your FileMaker server and saves the ZIP on your computer. It does not send the ZIP anywhere, and the ZIP holds no passwords.

## Third parties

- The only service the extension talks to by default is the FileMaker Server you configured.
- When you preview a web form, its packages are downloaded from the public npm registry.
- If you publish a portal or create a server for it, the extension also contacts the server or the hosting service you choose (see [Publishing a portal](#publishing-a-portal)).
- If you switch on the optional AI features (off by default), the data you approve — layout and script names, and record values within the session limits — goes to the model provider selected through VS Code's language model API (for example the model you choose in Copilot), or, when you start the AI server for external tools, to the provider configured in the client you connect there. The extension does not choose or contact a provider on its own.

## GDPR and CCPA

- Under GDPR and CCPA the extension collects no personal data for its authors, does not sell anything and shares nothing; there is no vendor-side profile of you to disclose.
- Whatever it stores lives on your machine, under your control. Deleting a profile removes its metadata, its credentials and its saved queries. Request history, diagnostics, schema snapshots, environment sets and recent job summaries are separate: they are removed by clearing the extension's state or the workspace files (see the [data handling notes](docs/DATA_HANDLING.md)). The AI activity log lives in the extension's storage folder and is removed by clearing that folder; uninstalling the extension does not do this by itself.
- Requests about data your organisation holds go to your organisation. Questions about the extension itself are below.

## Questions about this policy

Send privacy questions through the channels in the [security policy](SECURITY.md); the same routes reach the maintainers.
