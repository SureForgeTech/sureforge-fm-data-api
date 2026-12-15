export const AGENT_PORTAL_GUIDANCE = `## Web portals over the FileMaker Data API (FileMaker Data API Tools)

### Choose the tool for the job

Use Claris's Agentic Development Kit (ADK) and its \`filemaker\` CLI and \`adk\` tools for work inside FileMaker: tables, fields, layouts, scripts, privilege sets and Web Viewer apps. Use the FileMaker Data API Tools extension's portal generator for pages served outside FileMaker, including public forms, record lists and staff pages. For an external portal, skip hand-written Data API fetch code and Web Viewer apps.

This guidance follows [Claris's ADK help](https://help.claris.com/en/agentic-development-kit-help/content/index.html). Claris describes ADK as pre-release software. Reading ADK projects and adding guidance to their \`AGENTS.md\` were tried with ADK 0.18.0 and FileMaker Pro 26.1.2 on 2026-12-07.

### Prepare the FileMaker file

- Decide what visitors may see and do. Give each portal its own layout with only the fields the portal may read or write. The Data API exposes the fields on that layout.
- Use stored, non-global container fields for uploads. Attach value lists to the layout's fields for drop-downs.
- Give the portal a dedicated account. Grant its privilege set the \`fmrest\` extended privilege and access only to the records, layouts and scripts the portal needs. Per Claris's documentation, the ADK uses a [Full Access] account. Keep that account out of the portal.
- Keep layout, field and script names exactly as FileMaker stores them. Never trim them. When changing a layout a published portal uses, regenerate and retest the portal before relying on the changed layout.

### Build, preview and publish

- Run **FileMaker: Create FM Web App** to choose fields and build the form. Your editable source files are \`.fmweb/intakes/<form-id>.intake.json\` and \`.fmweb/layouts/<layout-id>.layout.json\`. Change those definitions or use the extension's editor.
- Use **Save and preview sample** in the form editor or **FileMaker: Build a Portal** → **Preview saved portal**. The direct preview command is **FileMaker: Start FM Web Preview Server**. Use **Save to FileMaker** only with a test database.
- Run **FileMaker: Build a Portal** → **Prepare for publishing** for the chosen starter. Copy the whole active bundle from the directory the wizard reports. The default is \`.fmweb/deploy/default/\` and a named environment uses \`.fmweb/deploy/<environment-id>/\`. Use the bundle’s \`DEPLOY.md\` and \`.env.example\`. The default guide is also copied to \`.fmweb/deploy/DEPLOY.md\`.
- Use the same copy, build and restart procedure after a promotion or rollback. Keep \`runtime-next/\`, \`intakes/\` and \`intake-layouts/\` together. Check \`GET /api/health\` against the copied \`portal.meta.json\` before sending a test submission and checking it in FileMaker.
- Runtime files marked \`fmweb-managed\` are extension-managed and may be overwritten on regeneration. Keep changes in the source definitions and rerun the extension's commands. Keep your lockfile and host settings. Exported definitions are deployment copies of user-owned JSON. The extension asks before replacing changed copies.

### Set up the host and test

- Use HTTPS for the portal and its FileMaker Data API connection. Set \`FMWEB_DATA_API_URL\`, \`FMWEB_DATA_DATABASE\`, \`FMWEB_DATA_USERNAME\`, \`FMWEB_DATA_PASSWORD\` and \`FMWEB_STAFF_SECRET\` in the host's environment. Keep the portal's password and staff secret there only. Never put them in \`adk.json\`, \`AGENTS.md\`, source files, commits or prompts.
- Use a test database and rerun portal checks after every schema or layout change. Check what FileMaker Server actually returns. Paging past the last record can return error 101, a search with no matches can return code 401 with HTTP 200, and ordinary text fields can report a maximum length of 0.

### Keep the two MCP connections separate

Per Claris's documentation, \`adk mcp\` works through FileMaker Pro on the developer's computer under the signed-in account. The extension's optional AI tools use the Data API and the connection the user chose. They are read-only unless the user allows writes. Never give either tool the other tool's credentials.

Hosted ADK connections use port 5003 with a Full Access account and need Allow ADK Connections enabled on FileMaker Server 26.1.1 or later (26.1.1 needs a manual ClarisConfig.json step; 26.1.2 and later do not). Never give the portal the ADK's account: the extension and published portals use the FileMaker Data API over HTTPS with a separate limited account with the \`fmrest\` extended privilege.
`;
