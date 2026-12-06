# The path to a FileMaker web portal

Use FileMaker Data API Tools in VS Code to build a web form or a small portal that people can use in their browsers. FileMaker Server keeps the data. Your web host runs the portal after you close VS Code.

To reopen this guide in VS Code, run **FileMaker: Open the Web Portal Guide** or choose **Read the web portal guide** in **FileMaker: Build a Portal**.

1. **Decide what visitors may see and do.** List the fields a visitor can submit and the records they may see. Decide what only signed-in staff may view or edit.
2. **Prepare the FileMaker file.** Do this by hand in FileMaker or with Claris's ADK and an agent (see [the preview status below](#working-with-clariss-agentic-development-kit)).
   - Make a dedicated FileMaker layout for each portal. Put only the fields the portal may read or write on that layout. The Data API exposes the fields on the layout.
   - Use stored, non-global container fields for uploads. Attach value lists to the layout's fields for drop-downs.
   - Create a dedicated account with the `fmrest` extended privilege and access only to the records, layouts and scripts the portal needs. Keep [Full Access] accounts out of the portal.
   - Keep exact layout, field and script names, including any spaces. Regenerate and retest the portal when a layout it uses changes.
3. **Connect.** Run **FileMaker: Add Connection Profile**, enter the HTTPS address and the portal account, then test and save. For a hosted file listed in an ADK project, you can start with **FileMaker: Connect to the FileMaker File in This ADK Project**.
4. **Build.** Run **FileMaker: Build a Portal** to choose a starter and see its available actions, or open the form editor with **FileMaker: Create FM Web App**. Choose your FileMaker fields, set the labels and decide who can see any record pages. The sample fields let you start without a server.
5. **Preview and test.** Choose **Save and preview sample** to try the form with made-up data. Use **Save to FileMaker** with a test database to confirm field mappings, record creation and staff access. Check uploads, confirmation email and any submission script in a test deployment. Repeat your checks after schema or layout changes. [Build a web form and publish it](USER_GUIDE.md#build-a-web-form-and-publish-it)
6. **Prepare for publishing and deploy.** In **FileMaker: Build a Portal**, choose your starter and **Prepare for publishing**. Read `.fmweb/deploy/DEPLOY.md`, deploy the whole `.fmweb/generated/` folder and set the FileMaker credentials and staff secret in the host's environment. Serve the portal and connect to FileMaker over HTTPS.
7. **Operate the portal.** Use the staff area at `/staff/<form-id>` to review submissions. Check submission and upload limits before launch. When the extension ships a runtime template update, regenerate, retest and redeploy.

## Which tool for which job

| Job | Tool |
| --- | --- |
| Build native layouts, change schema and scripts, or build Web Viewer apps that run inside FileMaker | FileMaker Pro, by hand or with Claris's ADK and an agent |
| Build a public web portal, test the Data API, generate TypeScript types, or run batch exports and updates | FileMaker Data API Tools in VS Code |

WebDirect puts your FileMaker layouts and workflows in a browser as a FileMaker session. A portal is a separate site with its own public and staff pages and reaches FileMaker through the Data API.

## Working with Claris's Agentic Development Kit

This guide uses Claris's published documentation for the Developer Preview as of December 2026. The extension team has yet to try it with the ADK installed. The preview may change, and reports from your setup are welcome. [Report an issue](https://github.com/SureForgeTech/sureforge-fm-data-api/issues/new/choose)

- Open the ADK project folder in VS Code. The connection command and the **Connect from your Claris ADK project** walkthrough step appear when a workspace folder has an `adk.json` at its root. Pick a file if prompted. In a trusted workspace, the wizard fills in the hosted file's HTTPS server, database and optional account name. It can also offer a saved connection to the same server and database. Check the details, enter the dedicated portal account and decide when to test and save. To use a local file with the Data API, first host it on FileMaker Server.
- Run **FileMaker: Add Web Portal Guidance for AI Agents** in a trusted workspace to put the portal steps in the folder's `AGENTS.md`. The command asks before writing, updates its own marked section, and keeps the rest of the file.
- The extension reads `adk.json` without changing it. Portal generation runs under `.fmweb/`, leaving the ADK's root files, `webviewer-apps/` and `vendor/@adk/` alone.
