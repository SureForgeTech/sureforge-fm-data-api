# The path to a FileMaker web portal

Use FileMaker Data API Tools in VS Code to build a web form or a small portal that people can use in their browsers. FileMaker Server keeps the data. Your web host runs the portal after you close VS Code.

To reopen this guide in VS Code, run **FileMaker: Open the Web Portal Guide** or choose **Read the web portal guide** in **FileMaker: Build a Portal**.

1. **Decide what visitors may see and do.** List the fields a visitor can submit and the records they may see. Decide what only signed-in staff may view or edit.
2. **Prepare the FileMaker file.** Check FileMaker Server. Turn on the FileMaker Data API in **Admin Console → Connectors** and [install a trusted certificate](#filemaker-server-certificate). The account and privilege set are set up in FileMaker Pro under **File → Manage → Security**, as listed below.
   - Make a dedicated FileMaker layout for each portal. Put only the fields the portal may read or write on that layout. The Data API exposes the fields on the layout.
   - Use stored, non-global container fields for uploads. Attach value lists to the layout's fields for drop-downs.
   - Create a dedicated account and a privilege set only for the portal. Check each area in the privilege set:
     - **Records**. Allow Create on the form's table. Allow View only for records the list or staff area should show. Use a record-level calculation to limit them. Allow Edit only where staff edit or the form uploads to a container after record creation. Deny Delete.
     - **Layouts**. Allow only the portal's layouts. The layout itself can be view only; set **Records via this layout** to modifiable so the portal can create records.
     - **Value lists**. Allow only those on the portal's layouts.
     - **Scripts**. Allow only the post-submission script, if you use one.
     - **Extended privileges**. Enable only `fmrest` (Access via FileMaker Data API).
   - The portal's record rule filters what it shows. The FileMaker privilege set is the limit that holds if anything else fails. Real-server testing so far used a full-access account. Test your dedicated account before sharing the portal.
   - **The checklist for your own portal.** `DEPLOY.md` now carries a **FileMaker account checklist** built from the forms you publish: the exact layouts, the related tables, the one script each form runs and whether edit rights are needed. A form that only creates records names nothing else. Prepare for publishing also checks the account of your selected connection against every saved portal and warns when the account can reach layouts or scripts no saved portal uses.
     - The check reads which layouts and scripts the account can see, the same read-only calls the connection test makes. It cannot tell what the account may do with the records it can see: Delete, record-level edit rights and record rules are not visible through the Data API, and the check never writes or deletes a record. A name the account cannot use may be refused by its privilege set or simply absent from the file.
     - Connect with the same limited account the portal will use, so the check reads that account and not a full-access one. Creating the account and the privilege set stays a manual step in FileMaker Pro.
   - Keep exact layout, field and script names, including any spaces.
3. **Connect.** In **FileMaker: Start Here**, choose **Connect and Test → Add Connection Profile**, enter the HTTPS address and the portal account, then test and save. For a hosted file listed in an ADK project, you can start with **FileMaker: Connect to the FileMaker File in This ADK Project**.
4. **Build.** In **FileMaker: Start Here**, choose **Build a Web App → Build a Portal**, choose a starter, then choose **Create or resume the app**. Choose your FileMaker fields, set the labels and decide who can see any record pages. Use **Try sample fields** to start without a server. In 1.13.0, you get a [review when you switch a saved sample to FileMaker fields](FM_WEB.md#review-a-switch-to-filemaker-fields). To reopen a saved form, choose the same starter and **Edit form and exact field mappings**.
5. **Preview and test.** Choose **Save and preview sample** to try the form with made-up data. Use **Save to FileMaker** with a test database to confirm field mappings, record creation and staff access. Check uploads, confirmation email and any submission script in a test deployment. Repeat your checks after schema or layout changes. [Build a web form and publish it](USER_GUIDE.md#build-a-web-form-and-publish-it)
6. **Prepare for publishing and deploy.** The shortest way is **FileMaker: Publish Your Portal**: it puts the portal on your own Linux server or saves a ZIP. See [Publish your portal](PUBLISHING.md). To host it another way: In **FileMaker: Build a Portal**, choose your starter and **Prepare for publishing**. In 1.14.0, choose the saved forms you want to include. Check the public form and record page list in `DEPLOY.md` before copying anything to the host.
   - **Marketplace 1.12.1** writes `.fmweb/deploy/DEPLOY.md`. Follow it and deploy `runtime-next`, `intakes` and `intake-layouts` together from `.fmweb/generated/`.
   - **Version 1.13.0 and later:** Approve the exact FileMaker mappings for all bundled forms and copy the whole active bundle reported by the wizard from `.fmweb/deploy/default/` or `.fmweb/deploy/<environment-id>/`. The 1.14.0 bundle ships with a verified npm lockfile and a Dockerfile. Use the same steps after promotion or rollback. Follow the bundle’s `DEPLOY.md`, then check `/api/health` after the host restarts and compare its version with the copied `portal.meta.json`. [Local portal releases](FM_WEB.md#local-portal-releases)
   - [Choose a host](#choose-a-web-host) and set the FileMaker credentials and staff secret in the host’s environment. Serve the portal and connect to FileMaker over HTTPS.
   - **Keep it running.** Run one copy of the app and set it to start at boot and restart after a crash. In a container, set a restart policy. Staff sign in again after each restart. Preserve the private receipt state directory across deploys and rollback. [Hosted submission receipts](FM_WEB.md#hosted-submission-receipts) · [Rollback to an older runtime](../UPGRADE.md#upgrading-from-1130-to-1140)
   - Check submission and upload limits before launch. If a public form sends confirmation emails, add a bot check at the proxy or host, such as Cloudflare Turnstile. Anyone can type any email address.
   - Read [Security and credentials for a generated portal](PORTAL_SECURITY.md) before you go live: where the passwords live, what the portal stores, logs and sends, and how to change a credential.
7. **Run and maintain the portal.** Test the form at `/intake/<form-id>` and review the submission at `/staff/<form-id>`. If you enabled a record list, open `/portal/<form-id>`. If you enabled record details, find their address in `DEPLOY.md` or open a record from the list.
   - If you rename a FileMaker field or layout, reopen the form and choose **Choose FileMaker fields** to select the layout and fields again. Save, choose **Prepare for publishing**, then redeploy and test. A request using the old name can show “temporarily unavailable” while the portal's log on the host names code 102 for a field or 105 for a layout.
   - If the portal account's password changes, update `FMWEB_DATA_PASSWORD` on the host and restart the app.
   - To remove a staff member, take their named account out of `FMWEB_STAFF_ACCOUNTS` and restart the app. If they know the shared staff password, change `FMWEB_STAFF_SECRET` too. If you used **Publish Your Portal**, the shared password is the `staff` entry in `FMWEB_STAFF_ACCOUNTS`: publish again with **Change the sign-in the website uses** selected, and the website gets a new one.
   - When the extension ships a runtime template update, prepare for publishing again, redeploy and retest.
   - If the site stops working, see [My published portal does not work](TROUBLESHOOTING.md#my-published-portal-does-not-work).

## What a portal does today

| Feature            | What to expect                                                                                                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in            | Only staff sign in. There are no visitor accounts.                                                                                                                                                                   |
| Staff workspaces   | Optional `workspaces.json` groups staff views for named accounts. Grants are checked on each request across staff and staff-only portal pages, edits, dashboards and CSV export, and never change an account's role. |
| Record changes     | Visitors can submit new records. Staff with edit access can edit in the staff area. The portal has no Delete action.                                                                                                 |
| FileMaker layouts  | Each form uses one layout.                                                                                                                                                                                           |
| Record rule        | The field value must exactly match the text you set, including case and spaces.                                                                                                                                      |
| Record list search | The portal looks for text in the records it read. It does not run a FileMaker find.                                                                                                                                  |
| Record list size   | The portal reads up to 10,000 records before applying its record rule and search.                                                                                                                                    |

## Choose a web host

| Host                                                      | Support                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server or virtual machine behind HTTPS                    | Works with Node.js 20.9 or later. Use systemd or pm2 on Linux, or a service wrapper on Windows.                                                                                                                                                                                                                                                                                                                                               |
| Container behind HTTPS                                    | Newly generated bundles include a Node 22 Dockerfile and an npm lockfile. Use Docker Engine 28.0.0 or later with a NAT-mode bridge and direct routing disabled. Follow the steps in the copied bundle’s `DEPLOY.md`. Publish the container port on host loopback and send visitor traffic through an HTTPS proxy. Keep one instance and retain the previous image for rollback. Older bundles use the instructions shipped with that release. |
| Serverless functions, such as Vercel or Netlify Functions | Unsupported. The portal needs one long-running process. Staff sessions live in memory, and the app reads its forms from files beside it.                                                                                                                                                                                                                                                                                                      |

On the FileMaker Server machine, port 443 is already used by FileMaker's web server. Run the portal on another port behind an HTTPS reverse proxy. The proxy must pass the browser's original `Host` header, including any port.

## FileMaker Server certificate

The published portal connects to FileMaker Server from your web host. Trusting a certificate in VS Code applies only to the extension. In FileMaker Server Admin Console, go to **Configuration → SSL Certificate** and install a certificate from a public authority. The default self-signed certificate will not work. For a company certificate authority, set `NODE_EXTRA_CA_CERTS` on the host to the path of its PEM file and restart the app.

## Which tool for which job

| Job                                                                                                       | Tool                                                     |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Build native layouts, change schema and scripts, or build Web Viewer apps that run inside FileMaker       | FileMaker Pro, by hand or with Claris's ADK and an agent |
| Build a public web portal, test the Data API, generate TypeScript types, or run batch exports and updates | FileMaker Data API Tools in VS Code                      |

WebDirect puts your FileMaker layouts and workflows in a browser as a FileMaker session. A portal is a separate site with its own public and staff pages and reaches FileMaker through the Data API.

## Working with Claris's Agentic Development Kit

These steps follow [Claris's ADK help](https://help.claris.com/en/agentic-development-kit-help/content/index.html). Claris describes ADK as pre-release software. On 2026-12-07 the extension was tried with ADK 0.18.0 and FileMaker Pro 26.1.2: it read the project ADK created, and its guidance left ADK's own `AGENTS.md` text alone. [Real-server runs](COMPATIBILITY.md#real-server-runs)

ADK connects to hosted files over port 5003 with a [Full Access] account. It needs FileMaker Server 26.1.1 or later with **Allow ADK Connections** turned on in **Admin Console → Configuration → General Settings** (off by default). Version 26.1.1 also needs a manual `ClarisConfig.json` step; 26.1.2 and later do not. The extension and published portals use the FileMaker Data API over HTTPS, normally port 443, with a separate limited account whose privilege set has `fmrest` and only the access the portal needs. Never give the portal the ADK's account.

- Open the ADK project folder in VS Code. The connection command and the **Connect from your Claris ADK project** walkthrough step appear when a workspace folder has an `adk.json` at its root. Pick a file if prompted. In a trusted workspace, the wizard fills in the hosted file's HTTPS server and database, leaving the account name empty. It can also offer a saved connection to the same server and database; choosing one connects right away with that connection's account, so pick it only if it already uses the limited portal account, or choose **Add a New Connection**. Check the details, enter the dedicated portal account and decide when to test and save. To use a local file with the Data API, first host it on FileMaker Server.
- ADK projects ship their own `AGENTS.md`. Run **FileMaker: Add Web Portal Guidance for AI Agents** in a trusted workspace to add the portal steps. The command asks before writing, adds or updates its own marked section, and leaves the rest of the file alone.
- The extension reads `adk.json` without changing it. Portal generation runs under `.fmweb/`, leaving the ADK's root files, `webviewer-apps/` and `vendor/@adk/` alone.

If you try this path, tell us how it went: [Share a test report](https://github.com/SureForgeTech/sureforge-fm-data-api/issues/new?template=real-server-report.yml).
