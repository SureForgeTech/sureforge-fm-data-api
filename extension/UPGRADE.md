# Upgrade Guide

What to do, and what will look different, when you move from one version to the next. Each section lists only changes you can notice. For everything else, see the [Changelog](./CHANGELOG.md).

## Upgrading from 1.16.0 to 1.17.0

Your connections, saved queries, forms and published portals carry over. If you are coming from an older version, also read the sections below.

- **Prepare your portals again to get the changes.** Run **Prepare for publishing**, check the preview, then publish. This moves the portal to runtime template 48. Files you edited yourself are left alone. Until you do this, a published portal keeps working as it does now.
- **Staff record deletion was never part of the portal.** No version ever offered it; the staff screens have no delete control. A hand-made delete request is now refused with 403 instead of 400, before any FileMaker call, even on a host that sets `FMWEB_STAFF_DELETE_ENABLED=1`. Keep deleting records in FileMaker, the way you always have.
- **Customer sign-in needs the ZIP deployment.** The portal mails a one-time code to the visitor, and **Publish Your Portal** does not send mail settings to the server, so it refuses to publish a portal with customer pages for now. Download the ZIP, follow `DEPLOY.md` on your host, and fill in the `FMWEB_MAIL_` settings before customers can sign in.
- **Staff sign-in by code needs the ZIP deployment too.** The code is sent by mail, and **Publish Your Portal** does not send mail settings to the server: the published portal's `portal.env` holds only the FileMaker sign-in and the staff password. Without the mail settings the code path stays off, so the staff page does not offer the code and a request for one is refused with 403. Download the ZIP, follow `DEPLOY.md` on your host, and fill in the `FMWEB_MAIL_` settings there, with `FMWEB_STAFF_EMAIL_SIGNIN` and `FMWEB_STAFF_EMAILS`.
- **The Script Runner keeps a record ID with its connection and layout.** A record ID is forgotten when the panel moves to another layout or another connection, and a run carries it only while it still belongs to the layout and the connection on screen, so nothing goes out while the layouts of a new connection are still loading. A record ID typed before the layouts arrive is kept. Type the record ID again when you change layout or connection on purpose.
- **Staff sign-in by code is off until you turn it on.** Set `FMWEB_STAFF_EMAIL_SIGNIN` to `1`, give every named account its own address in `FMWEB_STAFF_EMAILS`, and fill in the mail settings. The password sign-in keeps working exactly as before, and the portal refuses to run while two accounts share one address.
- **The sign-in pages look different.** Customer and staff sign-in are now one clear card with full-size boxes, in your form's own colors and with your organization's name for customers. Nothing needs to be entered again.
- **Going back needs a copy of your forms.** A form you create or save in 1.17.0 gets a newer format — the saved form format moves from 10 to 11 — that 1.16.0 cannot open. Forms you only open, and do not save, stay as they were. Before you upgrade, commit or copy the `.fmweb` folder in your project.

To go back, install 1.16.0 from the Marketplace's version list and restore your copy of the forms. Portals made with 1.17.0 stay online, but do not prepare them again with the older version.

## Upgrading from 1.15.1 to 1.16.0

Your connections, saved queries, forms and published portals carry over. If you are coming from an older version, also read the sections below.

- **Prepare your portals again to get the changes.** Run **Prepare for publishing**, check the preview, then publish. This moves the portal to runtime template 46. Files you edited yourself are left alone. Until you do this, a published portal keeps working as it does now.
- **Read the FileMaker account checklist.** **Prepare for publishing** now adds it to `DEPLOY.md` and warns when the account can see layouts or scripts your saved forms do not use. The warning does not stop you from publishing.
- **Going back needs a copy of your forms.** A form you create or save in 1.16.0 gets a newer format that 1.15.1 cannot open. Forms you only open, and do not save, stay as they were. Before you upgrade, commit or copy the `.fmweb` folder in your project.

To go back, install 1.15.1 from the Marketplace's version list and restore your copy of the forms. Portals made with 1.16.0 stay online, but do not prepare them again with the older version.

## Upgrading from 1.15.0 to 1.15.1

Your connections, saved queries, forms and published portals carry over. If you are coming from 1.13.0, also read the two sections below.

- **Prepare your portals again to get the public list fix.** Run **Prepare for publishing**, check the preview, then publish. This moves the portal to runtime template 42. Files you edited yourself are left alone. Until you do this, a published portal keeps working as it does now.
- **Creating a DigitalOcean server costs money and is optional.** **New server on DigitalOcean** orders a server only after you agree to its price. DigitalOcean charges you until you delete the server in its control panel; going back to an older extension or uninstalling does not delete it. This has not been tested with a live DigitalOcean account.

To go back, install 1.15.0 from the Marketplace's version list. Portals made with 1.15.1 stay online, but do not prepare them again with the older version.

## Upgrading from 1.14.0 to 1.15.0

The Marketplace goes from 1.13.0 to 1.15.0, so also read [Upgrading from 1.13.0 to 1.14.0](#upgrading-from-1130-to-1140).

- **Your saved connections and forms keep working.** The connection screen looks different, but nothing needs to be entered again.
- **Existing portals get the new look when you prepare them again.** Run **Prepare for publishing**, check the preview, then deploy. Files you edited yourself are left alone. To keep the current look, do not redeploy.
- **FileMaker layouts are checked before publishing.** If a mapped field was renamed, removed or can no longer be written, publishing stops and names the field.
- **Record pages made from a template start for staff only.** Forms you already saved keep the access you chose.
- **Publish Your Portal is a new way to deploy, not a required one.** A portal you deployed yourself stays where it is. The new page does not take it over. Before you publish to the same server, stop the portal you deployed there, keep its receipt directory, and read [Publish your portal](docs/PUBLISHING.md).

To go back, install 1.13.0 from the Marketplace's version list. Portals made with 1.15.0 stay online, but do not prepare them again with the older version.

## Upgrading from 1.13.0 to 1.14.0

Install the extension, then run **Prepare for publishing** to refresh an existing portal. Select the saved forms you want to deploy, review their FileMaker mappings, and copy the entire bundle. Keep the previous deployment available for rollback.

Use the supplied npm lockfile and follow the new bundle's `DEPLOY.md` for a Node.js host or the supplied Dockerfile. Preserve each portal's receipt state across deployments and rollbacks.

- **Node.js host.** Set `FMWEB_INTAKE_STATE_DIR` to a private, writable directory on persistent local storage.
- **Docker.** Keep the named volume in `DEPLOY.md`, mounted at `/portal/.fmweb-intake-state`. To move an existing receipt directory from a Node.js host, stop the old app, preserve the directory contents on the Docker host, and replace the named volume mount with a bind mount from that directory to `/portal/.fmweb-intake-state`. Give the container's `node` user access to the private directory and files. If you set `FMWEB_INTAKE_STATE_DIR` in the container, it must match the mount destination. Reuse the same mount and settings on later releases and rollbacks.

After deploying, check the version at `/api/health` and submit a test form.

Before rolling back to a runtime without persistent receipts, pause public submissions and reconcile any pending or uncertain attempts against FileMaker. Keep the receipt directory for the next upgrade. The older runtime loses receipt history on restart. Reopen the form when prior submissions have been accounted for.

Form branching, the staff grid and staff read-only rules are configured per form. [Publishing and FileMaker permissions](docs/WEB_PORTAL_PATH.md) · [Release notes](CHANGELOG.md)

## Upgrading from 1.12.1 to 1.13.0

Version 1.13.0 adds **Contact Form**, **Support Ticket**, **Membership Sign-up**, **Suggestion Box** and **RSVP**, bringing the total to ten. Pick the same starter to reopen its saved app. [Starter reference](docs/FM_WEB.md#the-fourteen-starters)

The form editor’s **Export app** and **Open source layout** buttons become **Save and export app** and **Save and open source layout**. Both save the form before running the action in either version.

When you switch a saved starter sample to FileMaker fields, choose the fields and read **Switch this starter to FileMaker fields?**. Choose **Open draft** to review the result. Record pages, confirmation email, the after-submit script and related rows start turned off. Review mappings, conditions, steps and sample wording before saving. Cancel the review to keep the saved app as it was. [Review a switch to FileMaker fields](docs/FM_WEB.md#review-a-switch-to-filemaker-fields)

To adopt local releases for an existing portal, run **Build a Portal → Prepare for publishing** with 1.13.0 to generate runtime template 29. Complete app generation and export, then choose **Approve FileMaker mappings** after checking the exact mapping of every bundled form. Saved samples must be mapped and saved before they can be published. Without named environments, the deployable bundle is `.fmweb/deploy/default/`. The guide and blank environment example are also copied to `.fmweb/deploy/` for compatibility. With named environments, choose a destination and use `.fmweb/deploy/<environment-id>/`. The first prepare establishes a versioned activation. Rollback needs a previous activation in that destination, so keep the deployment you used before upgrading.

Copy the reported active bundle as a unit, set the host’s environment, then build and restart the app. Compare `GET /api/health` with the version in the copied `portal.meta.json` and verify a submission separately. Promotion and rollback also require copying the new active folder and rebuilding and restarting the host. Installing a different extension version leaves the hosted app running its deployed files. To return a host to the pre-upgrade version, redeploy the copy you kept before the first prepare. [Local portal releases](docs/FM_WEB.md#local-portal-releases)

## Upgrading from 1.12.0 to 1.12.1

Your connections, saved queries, settings, forms and published portals carry over. No command or setting was added, removed or renamed, and setting defaults are unchanged. The portal template is unchanged, so published portals do not need to be regenerated.

### What you will notice

- **Connecting from a Claris ADK project leaves the account name empty.** ADK uses a Full Access account. **FileMaker: Connect to the FileMaker File in This ADK Project** no longer copies it into the connection wizard, and shows a reminder to use a separate account with only the access the portal needs and the fmrest privilege.
- **The ADK notes follow Claris's ADK help.** The Web Portal Guide, walkthrough and AI guidance link Claris's help and explain that ADK and published portals connect differently. They also say which parts were tried with ADK 0.18.0.

### Anything you need to do

- Nothing is required. If you connected from an ADK project before and saved the connection with the ADK's Full Access account, change that connection to a limited account with the fmrest privilege.

### Roll back to 1.12.0

In the Extensions view, open **FileMaker Data API Tools**, choose **Install Specific Version** and pick 1.12.0. Nothing is stored differently, so your data stays as it is.

## Upgrading from 1.11.0 to 1.12.0

Your connections, saved queries, settings and existing forms carry over. Three commands were added: **FileMaker: Open the Web Portal Guide**, **FileMaker: Connect to the FileMaker File in This ADK Project** and **FileMaker: Add Web Portal Guidance for AI Agents**. No command was removed or renamed. No setting was added, removed or renamed, and setting defaults are unchanged.

### What you will notice

- **Forms keep FileMaker control styles.** Radio buttons, checkbox sets and calendar fields become the same kinds of controls on the web form. In the form editor, **Choice style** switches a choice field between a drop-down, radio buttons and checkboxes. Checkbox answers are saved one per line, as FileMaker stores them. Value-list dividers are left out, and an optional radio question has a **No answer** choice.
- **Collect related rows.** Include a portal from the FileMaker layout, choose its fields and set the minimum and maximum rows. Visitors can add rows such as phone numbers or email addresses, saved together with the parent record. Staff can view these rows but cannot edit them yet.
- **Date pickers and concealed fields.** Date fields, including a FileMaker drop-down calendar, use the browser's date picker. A field set to conceal what is typed becomes a masked input. An existing value that is not a plain date stays visible as text.
- **Staff can edit dated records.** Staff can change or clear a date without losing it during another edit. Staff pages, public record pages and the staff CSV export show dates in year-month-day order. Existing date filter rules written as MM/DD/YYYY still match the same records.
- **A busy published form keeps taking submissions.** In 1.11.0, a form stopped after 1,000 submissions since the app last started. It now forgets the oldest saved submission and keeps working. While a submission is still remembered, resending it with the same answers does not create a second record; a submission whose save result was unclear is not forgotten while the app runs. This protection is kept in memory: once a submission has been forgotten, or after the app restarts, resending it can create a second record, so check FileMaker before resubmitting after an unclear result or a restart. If all 1,000 remembered submissions are still being saved or have unclear results, the form turns new submissions away until some of those saves finish or the app restarts.
- **Published portals use HTTPS for FileMaker.** A plain HTTP Data API address on another computer shows “temporarily unavailable.” Use HTTPS, or set `FMWEB_ALLOW_INSECURE_DATA_API=1` on a private network. An address on the same computer is allowed.
- **Submission and upload limits.** Each form accepts up to 60 new submissions per minute by default; set `FMWEB_INTAKE_MAX_PER_MINUTE` on the host to change it. Uploads have the same per-minute limit, wait up to 10 minutes for submission and must be uploaded again after expiry or use. With 50 files waiting, new uploads are refused until some are submitted or expire. Risky file types need an explicit entry in the form's accepted-file list.
- **Published pages and replies.** The home page is neutral and sample forms and developer pages are unavailable. Pages cannot be embedded in another page. Record lists can take up to 30 seconds to show changes made directly in FileMaker; portal changes show at once. Search stays visible when nothing matches. A refused submission keeps the answers available to edit. Confirmation emails limit repeated mail to one address and keep visitor text out of the subject. Without a mail server, published forms no longer show email text to visitors.
- **Clearer setup and safer edits.** Build a Portal's Create and Edit open the form editor. The Record Editor asks before discarding unsaved work, and the connection wizard refuses an older form's save if the connection has changed. Messages offer the next step. Connect, Disconnect and Diagnose Connection are also on a connection's right-click menu.

### Portal files the extension generated earlier

The app in `.fmweb/generated/runtime-next` moves to **template version 27**. New or updated files include `lib/intake-submission.ts`, `app/api/intake/[id]/route.ts`, the form at `app/intake/[id]/intake-form.tsx`, `lib/filemaker-deploy.ts`, `lib/filemaker-staff-adapter.ts`, `lib/portal-source.ts` and `lib/protective-headers.mjs`, along with the upload, record and staff pages and handlers.

When you generate again (**Prepare for publishing**, **Export app scaffold**, **Export app** or **FileMaker: Generate FM Web Next.js App**), the extension lists every app file that differs from the new version and asks to delete it before writing the new copy. If you cancel, nothing is generated and Prepare for publishing stops. If you edited a listed file, copy your edits somewhere safe before confirming, then copy them back into the new files. A listed folder is deleted with everything in it, including files the list does not name, so copy the whole folder if you added files to it. Regeneration keeps lockfiles and environment files. Complete the portal data export when asked; Prepare for publishing stops if you skip it. Forms deleted from the project are removed from the export.

### Anything you need to do

- **For an existing published portal, regenerate and redeploy.** Choose **Prepare for publishing** in **FileMaker: Build a Portal**, complete the export and put the new app on your host the same way as before. Updating the extension alone does not update a published portal.
- **Use Node.js 20.9 or later on the host.** Earlier guides said 20.
- **For related rows, allow Create on each related table as well as the parent table.** Check the portal account's privileges before publishing. See [Related rows on a form](./docs/FM_WEB.md#related-rows-on-a-form).
- **Back up your forms before saving them with 1.12.0.** Copy the project's `.fmweb` folder. The newer form format cannot be opened by 1.11.0; keep the backup if you might roll back.
- **Try your form with test data.** The template-27 runs on 2026-12-06 used one real FileMaker Server from the maintainer's computer. [Results](./docs/COMPATIBILITY.md#real-server-run-on-2026-12-06)

### Roll back to 1.11.0

1. Copy any files you edited or added in `.fmweb/generated/runtime-next`, along with `.env.local` and `package-lock.json`, somewhere safe.
2. Download the 1.11.0 `.vsix` from [GitHub releases](https://github.com/SureForgeTech/sureforge-fm-data-api/releases) and run **Extensions: Install from VSIX...** in VS Code, or use **Install Specific Version...** in the Extensions view and pick 1.11.0.
3. Restore the `.fmweb` backup made before upgrading. Forms saved with 1.12.0 need that older copy; later form edits will need to be made again.
4. Delete `.fmweb/generated/runtime-next` and generate the app again with 1.11.0, then copy back only the files you still need. Your connections, saved queries and settings carry over.

A published portal keeps running on its host. Rolling back the extension does not change it; redeploy the older app if you also need to roll back the portal. That brings back the 1,000-submission limit and the other problems fixed in 1.12.0.

## Upgrading from 1.10.1 to 1.11.0

Your connections, saved queries and settings carry over. No command or setting was added, removed or renamed. Most of this release is about web forms: you can now build a web form on top of your FileMaker data and publish it on your own server. The steps are in [Build a web form and publish it](./docs/USER_GUIDE.md#build-a-web-form-and-publish-it).

### What you will notice

- **New choices in the form editor** (**FileMaker: Create FM Web App**): pages, **Show this field only when**, file upload fields, **Record pages**, **Confirmation email** and **Post-submission script**. All of them are optional. A form you saved with 1.10.1 still opens and works as before.
- **Container fields in the field picker.** When you choose **Use FileMaker fields**, stored container fields are now offered, as file upload fields. Calculated and global containers are not offered.
- **A staff area in the preview.** After **Save to FileMaker** and **Enable FileMaker saves**, the preview also has a signed-in staff area at `/staff/<form id>`. Its password is in a file named `staff-credential`; the message in VS Code says where.
- **Prepare for publishing** is a new choice in the **FileMaker: Build a Portal** picker. It writes `DEPLOY.md` and `.env.example` to `.fmweb/deploy`.
- **A clearer message in Build a Portal.** If you preview, export or prepare an app you have not created yet, it now says to choose **Create or resume the app** first, instead of showing a "no such file or directory" error.
- **Container files in code and the Record Viewer.** The generated TypeScript client has new methods to upload a file to a container field and download one. Existing generated clients keep working; generate the client again to get the new methods. The Record Viewer can save a container's file to a folder you choose.

### Portal files the extension generated earlier

The app the extension generates (in `.fmweb/generated/runtime-next`) moves to a new version of its built-in files (template version 23). Portal files the extension generated earlier are replaced the next time you generate. You generate when you choose **Prepare for publishing**, **Export app** or **Export app scaffold**, or run **FileMaker: Generate FM Web Next.js App**. It first lists every app file that differs from the new version and asks to delete them; if you cancel, nothing is generated.

If you edited a listed file, copy your edits somewhere safe before you confirm, then copy them back into the new file. The private preview is not affected: it always runs a clean copy of the new files.

### Anything you need to do

- **Nothing, for most users.** You do not need to change any setting or connection.
- **Back up your web forms before upgrading.** Copy the `.fmweb` folder of each project that has a web form. A form saved with 1.11.0 is stored in a newer format that 1.10.1 cannot open (see below).
- **Before you publish,** try your form with test data. On 2026-12-05, a generated portal running on the maintainer's computer saved a contact on a real FileMaker Server. [What was tested and what to check before publishing](./docs/USER_GUIDE.md#build-a-web-form-and-publish-it)

### Roll back to 1.10.1

1. Download the 1.10.1 `.vsix` file from the [GitHub releases](https://github.com/SureForgeTech/sureforge-fm-data-api/releases) page.
2. In VS Code, run **Extensions: Install from VSIX...** and choose that file.

You can also use **Install Specific Version...** in the Extensions view and pick 1.10.1. Your connections, saved queries and settings are unchanged.

After rolling back:

- **Web forms saved with 1.11.0 do not open in 1.10.1.** Put back the copy of `.fmweb` you made before upgrading. Changes you made to a form with 1.11.0 are lost unless you make them again.
- **Generate the app again.** 1.10.1 treats the newer generated files as up to date and leaves them in place. Delete `.fmweb/generated/runtime-next` and generate it again with 1.10.1.
- A published form keeps running on its host; installing an older extension does not change it. Rolling back does not undo records already saved in FileMaker.

## Upgrading from 1.10.0 to 1.10.1

When you edit a saved connection's server, proxy, account or database, enter its password or proxy API key again. The extension clears the old credential before saving the new destination. If the new credential cannot be stored, the profile may already point at the new destination but cannot use the old credential; edit it and enter the credential again.

AI's `fm_delete_record` tool now previews only when called with `dryRun: true`. A non-preview call explains why deletion is unavailable. FileMaker's Data API delete route has no record-version condition, so the extension cannot guarantee that AI deletes only the version you approved. **FileMaker: Delete Record** remains available for a deletion you perform yourself. No profile, query or setting migration is needed.

To roll back, use **Install Specific Version...** and choose 1.10.0. A connection whose credential was cleared during a retarget will need that credential entered again after rollback.

## Upgrading from 1.9.0 to 1.10.0

Your profiles, saved queries and settings carry over. No command or setting was removed or renamed. This release adds FM Web form starters, generated client operations and a shorter Command Palette. All FileMaker commands remain available from the FileMaker home; set `filemaker.advanced.powerUserMode` if you want every command in the palette. The existing `Cmd+Alt+L` or `Ctrl+Alt+L` Layout Mode shortcut still works without that setting.

The **Create FM Web App** wizard offers Service Inquiry, Appointment Request and Application starters. **Try sample fields** restores the invented starter fields in the form editor; the saved app changes only when you save. Build a Portal asks which starter to use. The generated TypeScript client can sign in, check and close its session, run scripts, and pass a record's `modId` to an edit. These are new methods; existing generated clients keep working.

The Script Runner suggests server script names and offers a per-run timeout of 1 to 600 seconds. A timed-out script may still have run on the server; check the result before retrying. Batch update now accepts JSONL and semicolon-delimited CSV after you select the file shape. The import shows the date order the server will read. Set `filemaker.dateFormats` to `1` for the file's locale or `2` for ISO 8601; the default leaves the choice to the server.

The release also tightens safety:

- The repository moved to SureForgeTech/sureforge-fm-data-api, and documentation links point to the new site (<https://sureforgetech.github.io/sureforge-fm-data-api/>). Old GitHub links redirect; old website links do not.
- Changing a connection's server address clears its old certificate exceptions and custom CA file. If you change the gateway path, API path or database, enter the saved credentials again.
- Server addresses with a query string or fragment are refused. Custom CA files are limited to 1 MB and cannot contain private keys.
- A project's workspace settings can no longer select performance mode or raise your connection retry limit.
- Batch update reads a file that is one record per line (JSONL) or a spreadsheet's semicolon-delimited columns when you say so: the import asks which shape the file is instead of refusing it. The mode picker and the dry-run preview now say which date order the server will read the dates in.

To roll back, use **Install Specific Version...** in the Extensions view and pick 1.9.0.

## Upgrading from 1.8.0 to 1.9.0

Your profiles, saved queries and settings carry over; nothing stored needs converting. No command or setting was removed or renamed. This minor release adds related portal rows to Create Record and mostly improves safety. AI tools and enterprise mode remain off by default.

### Create Record can add related rows

On a direct connection, **FileMaker: Create Record** offers **Add row** for portals listed in the layout metadata. New rows are created with the parent record; existing related rows are not edited. Proxy connections explain that portal-row creation is unavailable.

### Batch update follows record editing and write rules

Executing **FileMaker: Batch Update from CSV/JSON** now needs `filemaker.features.recordEdit.enabled` as well as batch operations enabled, workspace trust and permission under the enterprise batch, record and write rules. The job checks policy and offline mode again before each row and stops with a reason if they change. The confirmation shows the layout, profile and server, with hidden characters made visible.

A file with more rows than `filemaker.batch.maxRecords` is refused before updates start; split it or deliberately raise the setting. Dry runs still write nothing and remain available when writes are disabled or offline mode is on; an offline dry run does not contact the server. The row cap applies to dry runs too. Dry runs still require `filemaker.features.batch.enabled` and a trusted folder.

### Certificate trust and AI access follow write rules

Trusting a saved server certificate and **FileMaker: Set AI Access for Connection** now follow locked-profile and enterprise write rules. They are unavailable in offline mode. Ask your administrator when policy prevents a change.

### Old saved addresses lose embedded credentials

A saved address containing a user name or password is cleaned up. A password moves to secure storage first, without replacing a password already saved there. A warning asks you to re-enter or confirm the credential in **Edit Connection Profile** before connecting. If secure storage fails or is unavailable, the old saved entry is kept for a later attempt so the password is not lost. A user name with no password is also removed. A URL password moves only for direct-auth profiles; a proxy-mode entry with a URL password is left as it was. The warning appears whenever an address contains credentials, even if the stored value is kept. New addresses with embedded credentials are still refused. Test Connection holds its temporary password and session token in memory only; removing a profile attempts to close its server session before deleting local secrets.

### Plain HTTP now shows a warning

Connect shows a non-blocking warning with no buttons; connecting continues regardless. It appears once per profile per session and only for non-loopback `http://` addresses. Loopback addresses are exempt. Use HTTPS so credentials and data are encrypted in transit.

### An untrusted folder cannot supply policy or cached schema

Until you trust a folder, `.vscode/filemaker.config.json` is ignored, the offline schema cache is not used, and environment and layout comparison are unavailable. In a trusted folder, cached schema is checked against its stored checksum before use; altered content is refused. Existing caches keep working after you change the hash algorithm.

### Three groups of settings now need User settings

Workspace values for these keys are ignored, even in a trusted folder. Move any value you still want to your **User** settings:

- `filemaker.snippets.includeAuthByDefault` (authorization placeholders in copied requests).
- `filemaker.schema.hashAlgorithm` (schema checksums).
- `filemaker.fmWeb.bridge.rateLimitPerSecond`, `filemaker.fmWeb.bridge.rateLimitBurst` and `filemaker.fmWeb.bridge.requestBudget` (local bridge limits).

Run **FileMaker: Show Effective Settings** to see which value applies.

### Write AI Context works with AI tools switched off

**FileMaker: Write AI Context** no longer needs `filemaker.ai.enabled`. It still follows `filemaker.features.ai.enabled`, enterprise AI policy and offline mode. It writes structure to a local file, with no record data; it does not switch on AI tools.

### Requests have time and size limits

Each server response is limited to **64 MiB** after decompression. Only record GET and find reads (including proxy `getRecord`/`findRecords`) renew their deadline after each 64 KiB; stalled or trickling reads stop. Other requests (writes, layout metadata, sign-in, sign-out and discovery) have the fixed base deadline from `filemaker.requestTimeoutMs` (default 15000 ms, maximum 120000 ms (2 minutes)). A script run uses that deadline too, unless the Script Runner's **Timeout (seconds)** gives that run its own (1 to 600 seconds). Upload deadlines grow with file size, last at least the request timeout and have a **30 minute ceiling**. The 30 minute transfer ceiling cannot be raised from settings. Connection setup still uses the base timeout. The separate container upload size setting is unchanged.

A timeout says **request timed out (after N s)** (uploads omit the seconds) after the operation name and tells you to raise `filemaker.requestTimeoutMs` for a slow server, or the request's own deadline when the request had one. After a timed-out change, check whether it was applied before trying again. For an oversized response, the notice names the failed action (for example, “Failed to run find query.”); **maxContentLength size of 67108864 exceeded** is in **Details**, under **Stack trace (redacted)**, with no HTTP status. To recover, ask for fewer records per page or reduce the response at the source. Raising the timeout does not raise the size limit or the 30 minute ceiling. An HTTP 413 means the server or gateway refused the request size; send a smaller file or fewer records.

### Errors, links, file names and confirmations look different

Errors appear on one line, shortened, with injected links broken; bracketed codes and file paths remain readable. Copied error reports keep server text inside code blocks. Record Editor and Record Viewer open container links only on the selected connection's own server. Suggested save names retain case and extension while unsafe characters are removed; exported layout and query names stay exact. Comparison reports and generated client README files show names safely. AI approvals, Layout Mode and preview script confirmations, and plugin consent show hidden characters as visible escapes and refuse values too long to show in full.

### Offline cache folders ignore their own contents in Git

The offline metadata cache folder now contains its own `.gitignore` with `*` and `!.gitignore`; the `.gitignore` itself stays visible and can be committed. Schema snapshots are not ignored and remain available to commit. Both can contain internal database names; review snapshots before sharing them.

### FM Web preview runs a clean private copy

The preview was a source-checkout feature in that release, unavailable in the Marketplace package. It listens only on `127.0.0.1:3000`, opens through a single-use private launch link and requires the resulting private session cookie. The bridge token stays on the preview server. Every request and every WebSocket upgrade, live reload included, passes the cookie and Host gate before Next.js sees it.

VS Code asks before installing or starting, and before a script runs from Layout Mode or a preview button, showing the script, escaped parameter and connection host. Cancelling preview startup stops the old preview and clears saved bridge credentials. Installation uses a clean private temporary copy, with install scripts disabled and separate npm configuration and cache. Your npm configuration and edited or added runtime files are left alone and listed as ignored. A layout with an edited or linked generated file is skipped with a warning. Only **FileMaker: Generate FM Web Next.js App** offers regeneration that deletes files, after **Regenerate from template** lists them by name and you confirm.

Only one script prompt can be open at a time, with a cooldown of 5 seconds after it closes.

On Windows, stopping uses `taskkill` with a 5 second limit; restarting shows a warning if stopping the previous preview fails.

On Windows, the preview searches absolute PATH entries for `node.exe` and `node_modules\npm\bin\npm-cli.js` (the standard Node.js installer layout); these can be in separate entries. A version manager such as nvm-windows works only if its PATH entries expose both files in those locations; a non-standard npm location may produce **Could not find Node.js and npm on PATH**. On macOS and Linux, the preview runs `npm` from PATH. Cancelling stops the process tree and removes private files without flashing a console window. Proxy and extra certificate environment settings pass through for company networks. Old marked temporary preview folders are removed only when older than one day and their owning extension-host process no longer exists (checked by process id). Each start resolves package versions again with `npm install`; see [FM Web reference](./docs/FM_WEB.md) for the remaining limits.

### Rolling back

Use **Install Specific Version...** in the Extensions view to install 1.8.0 from the Marketplace, or install its VSIX from the [GitHub release](https://github.com/SureForgeTech/sureforge-fm-data-api/releases/tag/v1.8.0). Profile data is unchanged. Passwords already moved to secure storage stay there under the same key; the offline cache gains only a `hashAlgorithm` field and a `.gitignore`. Installing an older version does not undo changes sent to FileMaker.

After rolling back, delete `.fmweb/generated/runtime-next` and generate it again with 1.8.0: 1.9.0 writes template version 10 (`proxy.ts`, `lib/preview-security.ts` and `/api/bridge`), while 1.8.0 expects its older template and a token in `.env.local` that 1.9.0 no longer writes.

## Upgrading from 1.7.0 to 1.8.0

Your profiles, saved queries and settings carry over; there is no data migration. No command or setting was removed or renamed, and no VS Code setting default changed; the on-screen changes you may notice are listed below. FileMaker Cloud sign-in with a Claris ID is still **not supported**.

### Connection wizard: pick a CA certificate with Browse

The certificate section in the connection wizard has a **Browse** button that opens the system file picker, so you can choose a PEM, CRT or CER file instead of typing the path. The path you choose is still saved with the profile and is used by **Test Connection**.

### Sign-in failures now say what to do

FileMaker error 212 now explains both possible causes: a mistyped password, or a privilege set that is missing the `fmrest` extended privilege, and it names the path in FileMaker Pro. Errors 212 and 9 also carry a Troubleshooting link in the Details report; other FileMaker codes keep their existing message.

### What looks different on screen

The Record Editor lists fields in your layout's order instead of alphabetical order; the Record Viewer, find form and generated web pages follow the same field rules. Schema Diff opens with **Show only changes** ticked; clear the box to see unchanged fields too.

### Web page generator: security update

The web page generator now uses Next.js 16.4.2, which fixes three published problems in Next.js: an image-handling flaw and a flaw in the `use cache` feature that could each run code, and a denial-of-service flaw. The extension itself did not use the affected parts, but an app you generated earlier keeps its old version. Run `npm install next@16.4.2` in `.fmweb/generated/runtime-next` to update that app.

### Rolling back

Use **Install Specific Version...** in the Extensions view to return to 1.7.0, or install its VSIX if you kept it (only tagged versions have a GitHub release). Profiles and saved data need no migration. Keep an untouched copy of exports before editing them. Version 1.7.0 has no **Browse** certificate picker, lists Record Editor fields alphabetically instead of in your layout's order, does not explain the `fmrest` cause for sign-in errors or link to Troubleshooting, and its web page generator still uses Next.js 16.3.8. Installing it does not undo record changes already sent to FileMaker.

## Upgrading from 1.6.0 to 1.7.0

Your profiles, saved queries and settings carry over; there is no data migration. No command or setting was removed or renamed, and no setting default changed. AI features remain off by default. Read these changes before importing an old export or sharing a connection report. FileMaker Cloud sign-in with a Claris ID is **not supported**.

### 1. Batch updates ask how to handle newer changes

Keep the exported `modId` (or reserved `__modId`) column unchanged. After confirming an update, choose **Check for newer changes (recommended)** or **Overwrite even if changed**. The first sends each row's exported version to FileMaker. A record changed since export is skipped with error **306**, appears in Jobs and **Copy failures**, and is not retried; other rows continue. The summary counts these skipped rows. Overwrite deliberately leaves out the version check and can replace someone else's newer work.

If no row has a version, a warning offers **Continue** or **Cancel**. Continuing cannot detect newer changes. If only some rows have versions, the prompt counts rows that cannot be checked. Export again to get versions, or review the unprotected rows yourself. A dry run sends no updates and shows version coverage, skipped columns and a sample of the values that would be sent. Duplicate record rows are skipped with a warning, and rows containing only skipped fields do not hide later changes. JSON record IDs and versions accept surrounding spaces; layout, script and field names still use every character exactly.

If a reply is lost and a retry gets 306, the extension reads the record again. It counts success only if the intended values already match. Different number formats are accepted only for fields known to be numbers. Text, dates and timestamps must match exactly, including spaces and leading zeros, apart from line endings; unknown field types use that exact comparison too. If it cannot confirm the result, the row says **Could not confirm: the first attempt may have succeeded**. Check the record before trying again.

### 2. Calculated, summary and container fields are read-only

When field details are available, the Record Editor disables calculation, summary and container fields, including repetitions, and leaves them out of Save and Create Record. Use **Upload to Container** for containers. Batch import skips these columns with warnings, and AI writes refuse them. Remove them from a file intended for import; related columns also are not a way to create related records. Global fields remain editable and say **Session-wide**. FileMaker still decides your account's field privileges. If field details cannot be read, the editor warns that it cannot identify read-only fields; check before saving. A failed Create Record field lookup shows an error; select another layout and then the intended layout again to retry.

### 3. Empty searches offer List records instead

An empty Query Builder form, `[]` or `[{}]` sends no find. Choose **List records instead** to list the current layout with the current page size, starting record and sort. Nothing is listed until you choose it. This needs a direct connection; a proxy connection asks you to enter criteria. Saved queries, batch exports, AI searches, generated clients and copied code still refuse empty searches. To find an empty field, use **is empty**, which supplies `=`.

### 4. CSV exports carry record versions and preserve text

The first two columns are `recordId` and `modId`. If those clash with layout fields, the record columns become `__recordId` and `__modId`, with more underscores if needed. Keep them first and together; do not edit their values. An older ambiguous file is refused: export again. Fields missing from the first record are included too. Imports and the Record Editor keep number-looking text, leading zeros and spaces instead of guessing its type. Number fields receive numbers only for safe decimal values; other entries stay text with a warning, so large numbers are not rounded. Empty CSV cells still leave a field unchanged. Duplicate column names are refused, and unsupported import formats explain which file to use.

**Excel-compatible CSV (UTF-8 BOM)** adds the encoding marker Excel needs. The formula-safety setting is unchanged and still defaults to on. Failed or cancelled exports leave an existing destination file alone. The final `__portalNote (export information)` column appears only when related rows are truncated; import ignores it. Keep it last or remove it. A CSV export does not contain complete related records when that note is present. The Record Viewer can **Load more** portal rows on a direct connection and retry a failed load; proxy portal paging and creating related rows remain unsupported.

### 5. Trusted fingerprints work with VS Code's default proxy setting

A trusted certificate fingerprint now works on a direct connection with every `http.proxySupport` value, including the default `override`. You no longer need to change that setting just to trust FileMaker Server's default certificate. The fingerprint is checked before credentials are sent; a changed certificate is refused even if a public authority trusts it. A trusted fingerprint takes priority over a CA file or the older Allow self-signed flag.

A pinned connection that needs an environment, VS Code or system/PAC proxy is refused with **PIN_THROUGH_PROXY**. Exclude the server from the proxy, or add it to `NO_PROXY` for an environment proxy if your network permits a direct connection. For a certificate with proper server names, you can instead forget the fingerprint and use the company CA file. CA-only profiles keep their existing certificate handling and proxy routing.

Older **Allow self-signed** profiles go direct unless an environment proxy applies. Behind that proxy their previous route remains, and VS Code may still replace their certificate handling. `http.proxySupport` does not disable an environment proxy. Failures that identify the proxy now say the proxy could not be reached and name the relevant settings. Advice to try `fallback` is limited to older certificate handling on that route, not CA-only failures. Prefer trusting a confirmed fingerprint or a public certificate to the older flag, which skips certificate checks when applied.

The wizard clears the trusted fingerprint when you change the server address, explains when a saved password can be kept, and offers **Save anyway** after a failed test. Certificate advice now distinguishes date problems, missing intermediates and Data API failures.

### 6. Test My Server and Diagnose Connection

**FileMaker: Test My Server** uses a separate temporary sign-in to read a record and check server behavior. Start with **Run read-only test**. Scratch-record writes and running a script need separate confirmation and the usual permissions. Use a disposable scratch layout for writes; if cleanup fails the report names the record to remove. The report omits passwords and record values, but review names and server details before sharing it.

**FileMaker: Diagnose Connection** checks a saved server or an address you type without saving it, signing in or changing trust. It checks the network, certificate and Data API, explains likely fixes, and shows the full fingerprint. **Copy Connection Diagnosis for Bug Report** offers to hide the server address, port and revealing certificate details. Network probes are direct; the Data API check uses the connection's settings. For proxy profiles this checks the FileMaker server, not the middleware's sign-in. Both commands need offline mode off. No new setting is needed.

One real server was first exercised on **2026-10-21**; later runs on 2026-12-05 and 2026-12-06 passed every check. The FileMaker Server version was not recorded. Its no-match find returned HTTP 200, code 401 and empty data. Other versions may answer differently. Any status with code 401 is still treated as no matches. [Current compatibility results](./docs/COMPATIBILITY.md)

### 7. Jobs and the Command Palette

**Cancel Job** and **Show Jobs** are always shown, even when power-user mode is off. Cancel stops new requests but waits for sent updates to finish; it does not undo changes. Jobs show changed, failed and untouched records separately and offer **Copy failures** with error codes. During this session the lists are complete. After restart recent jobs keep all counts and at most 1,000 entries per list, marked when shortened. Copy a full list before restarting if you need it. Cancelled exports say no file was written.

### 8. Safer edits, files and saved queries

- A NUL character (U+0000) can make FileMaker drop the text after it. Save and Create Record now ask you to remove it or cancel, naming repeating fields that would become empty. Batch import refuses the whole affected row; AI writes refuse the value. Other characters stay unchanged.
- Generated code asks before replacing unrelated files: **Overwrite**, **Skip existing**, or **Cancel**. The client chooser starts in the generated folder. AI context asks before adding its section to an existing file and refuses project document names such as README.md and CHANGELOG.md. Closing a confirmation cancels; duplicate Cancel buttons are gone.
- A workspace opened through a symbolic link works for generation. Linked output folders are refused before files or folders are created, and refusals are shown clearly. Generated types use actual field types and repetitions and avoid duplicate properties. Names remain exact.
- For source-checkout users, unedited FM Web pages from version 1.0.0 can be refreshed. Edited runtime files remain untouched. FM Web generation and preview are still absent from the Marketplace package; Layout Mode remains available.
- Deleting a saved query from **Manage** asks for confirmation. Invalid JSON or a file without a list of saved queries shows a clear import error and leaves existing queries alone. Failed query, comparison export and snapshot operations show handled errors.

### Smaller changes

- Panels and Layout Mode follow light, dark and high-contrast editor themes. Narrow query controls stay inside the panel, and new Layout Mode fields go below existing objects.
- Opening Edit Record by ID loads the record. Repeated clicks do not start duplicate requests, and failed queries or scripts clear stale results. Repeated field choices and counts are shown once, with notes in the editor and Layout Inspector.
- Long script parameters use a stored text field for the necessary find. An empty layout, no match or missing script status cannot claim a successful script run. Generated clients explain empty searches and server errors; timeout and paging messages give clearer next steps.
- Cancelling one request does not cancel another request's sign-in. Renewed sessions resume requests while closing the previous session in the background.
- Errors hide more passwords, API keys and tokens. Malformed AI hidden-field settings are reported consistently; which fields are hidden has not changed. A new [support page](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/SUPPORT.md) explains how to ask for help safely.

### Rolling back

Use **Install Specific Version...** in the Extensions view to return to 1.6.0, or install its VSIX if you kept it (only tagged versions have a GitHub release). Profiles and saved data need no migration. Keep an untouched copy of exports before editing them. Version 1.6.0 does not protect batch updates with exported versions and may need the old certificate setting workaround. Installing it does not undo record changes already sent to FileMaker.

## Upgrading from 1.5.0 to 1.6.0

This is a minor release. Your profiles, saved queries, settings and stored data carry over unchanged, and no command or setting was removed or renamed. Nothing needs to be done for a normal install. These are the behavior changes you may notice.

### 1. Fields look the same everywhere, and Layout Mode can tidy a layout

The find form, Record Editor, Record Viewer and the generated web layout views now use the same field sizes, top labels and responsive spacing as Layout Mode. Your data and layouts are not changed, but these screens will look different from 1.5.0.

Layout Mode adds standard field sizes and spacing, an action that arranges the selected objects into a standard form, an action that standardizes them, and starter templates (blank, form, two-column, first portal; the templates are offered for a new, empty web layout). Arranging and standardizing each undo in one step. Nothing is rearranged until you choose an action; field names and behavior bindings stay as they are. Layout Mode now lists fields in FileMaker's field order instead of alphabetically.

**Apps you generated before:** the next time you run **Generate FM Web Next.js App** or **Start FM Web Preview Server**, the extension refreshes the managed runtime files in an app you generated earlier (template version 2 becomes 3: `page.tsx`, `bridge-client.ts`, `runtime-data.ts`, `runtime-behavior.ts` and `runtime-layout-client.tsx`). A managed file you edited is not overwritten: a warning names it, and you delete that file and run the command again to get a fresh copy; until then the preview cannot reach the bridge.

### 2. Trusting a certificate can need one VS Code setting

If you trust a server's certificate by its fingerprint (for example FileMaker Server's default certificate), the extension checks that one certificate itself. VS Code's **http.proxySupport** setting at its default, `override`, replaces the extension's own connection for servers that are not on your computer, so the trust cannot take effect and the normal certificate check applies instead. Before this release that ended in a misleading "not trusted" message right after you trusted the certificate.

- The trust dialog and the wizard now say this and name the setting, and the message after trusting offers to open it. Set **http.proxySupport** to `fallback`, or install a certificate from a public authority on the server and choose **Forget trusted certificate**.
- A server whose certificate VS Code already trusts (for example one from Let's Encrypt) keeps working, with or without an old trusted certificate on the profile.
- While the setting is `override`, a trusted certificate is not enforced: a different certificate that VS Code trusts would be accepted too.
- Profiles that connect to the same computer (`localhost`) are not affected.

In 1.7.0 this setting change is no longer needed for direct connections; see the 1.7.0 notes above.

### Smaller changes

- A script, layout or container field named `.` or `..` is refused before anything is sent, also in proxy mode.
- Copied TypeScript keeps a field named `__proto__`; copied proxy requests keep a trailing slash; copied API base paths stay as configured; curl output switches off bracket and brace expansion when needed.
- New files written by Write AI Context and new FM Web runtime files are readable by you only; a file that is replaced keeps its permissions.
- The Record Viewer also asks the server for the layout's field details at the same time as the record (when schema metadata is on); it is not added to the request history and a failure is ignored.
- The Output panel and **Show Effective Settings** warn when `ai.hiddenFields` is a string instead of a list.
- A profile changed in another VS Code window refreshes the connection status, the explorer and the AI tools within two seconds.

### Rolling back

Install the previous version from the Extensions view (**Install Specific Version...**) or from a [release](https://github.com/SureForgeTech/sureforge-fm-data-api/releases) (only tagged versions have one). Your data is not migrated, so nothing needs to be undone.

## Upgrading from 1.4.0 to 1.5.0

This is a minor release. Your profiles, saved queries, settings and stored data carry over unchanged, and no command or setting was removed or renamed. Nothing needs to be done for a normal install. These are the behavior changes you may notice.

### 1. Scripts run with a single request, and return only the script's answer

The extension now runs a script the way the Claris Data API Guide documents it: one `GET .../layouts/<layout>/script/<script>?script.param=<text>`. Before, it sent a `POST` that the Data API does not accept and then fell back to a find with the script attached, so every script run also read a record.

- A script run now reads no record. The result you get back is the script's result and error code only. If something you built (a Layout Mode `runScript` behavior, a plugin, an AI tool call) relied on the record data that used to come back with a script run, fetch the record with a find instead.
- A script parameter is sent percent-encoded exactly (a space is `%20`, never `+`). A parameter too long for a web address (about 2,000 characters) is sent in the body of a find limited to one record, which is the guide's other documented form. With a record ID and a parameter that long you get a clear error instead.
- A script or layout named `.` or `..` is refused with a message before anything is sent.
- **Copy as curl / fetch** in the Script Runner shows the same `GET` request.

### 2. Names are no longer trimmed

Layout, script and field names are now used exactly as the server lists them or as you typed them. A name with a leading or trailing space (for example ` Sales`) used to be turned into `Sales`, which could not be opened or, worse, pointed at a different layout. Layouts that differ only in spacing or case are now separate entries. Action: if you have a saved query, a generated type file or a snippet that was created for a layout whose name begins or ends with a space, check it still points where you expect. Names without such spaces are not affected.

### 3. `@filemaker` in the Chat view (new, off until you switch AI tools on)

VS Code's Chat view now lists a read-only `@filemaker` participant (`/layouts`, `/describe`, `/find`, `/explain`, `/help`). It reads the database only through the AI tools, so it does nothing until you turn those on (`filemaker.ai.enabled` and a connection chosen with **Set AI Access for Connection**; both are off by default), and it follows every AI setting, approval, limit, hidden-field rule and the kill switch. It has no command that changes a record or runs a script, even if you allowed writes and scripts for agent mode. In an untrusted workspace (Restricted Mode) it is listed but answers every request with "AI tools are not available right now" and reads nothing. It sends the language model only layout and field names and your own words, never record values or connection details. There is no new setting. See [Chat with @filemaker](./docs/USER_GUIDE.md#chat-with-filemaker).

### 4. Copy a request as code

**Copy request** in the Query Builder and Script Runner now offers curl, `fetch()`, a `.http` file (for the REST Client extension), a Postman collection and TypeScript, and the Record Viewer and Record Editor have **Copy request for this record**. A new command, **FileMaker: Copy Request as Code…**, copies a request for the active connection. Your password, session token and API key are never copied. The existing setting `filemaker.snippets.includeAuthByDefault` (default off) now covers all of these: with it on, copied requests show an `Authorization` header with a variable to fill in (for example `$FM_TOKEN`) instead of `<REDACTED>`. See [Copy a request as code](./docs/USER_GUIDE.md#copy-a-request-as-code).

### Smaller changes

- **Panels fit narrow editors.** Long layout names are clipped (full name in the tooltip) instead of widening the page; the Query Builder, Diagnostics and Layout Mode work from 360 px wide.
- **Record Editor and Record Viewer.** The editor says when fields are not shown because your account cannot access them, and names fields the record has no value for. The viewer loads the record it was opened for, or shows a hint when opened without one.
- **Connection wizard** shows a notice when the workspace is in Restricted Mode, with a **Manage Workspace Trust** button.
- **Refresh Schema Cache** also clears the layout list, so the next refresh reads layouts from the server again.
- A connection that drops while a reply is still arriving is reported as incomplete, not as a success.
- **Windows and Linux.** Updating a file marked read-only (Write AI Context, the FM Web runtime) works on Windows; the MCP shim waits longer for PowerShell; folder paths from MCP clients match regardless of letter case on Windows.
- Logs and diagnostics hide more secrets (single-quoted keys; `Cookie`, `Set-Cookie`, `Authorization` and `Proxy-Authorization` lines), and configured file paths now reject characters that render as blank.
- A badly formed `filemaker.ai.hiddenFields` value no longer switches hiding off: the valid names still hide.

### Rolling back

Install the previous version from the Extensions view (**Install Specific Version...**) or from a [release](https://github.com/SureForgeTech/sureforge-fm-data-api/releases) (only tagged versions have one). Your data is not migrated, so nothing needs to be undone.

## Upgrading from 1.3.0 to 1.4.0

This is a minor release. Your profiles, saved queries, settings and stored data carry over unchanged, and no command or setting was removed. Nothing needs to be done for a normal install. These are the behavior changes you may notice, and what to do about each.

### 1. A repository file can no longer grant a role or switch protections off

A workspace `.vscode/settings.json` or `.vscode/filemaker.config.json` can make the extension stricter. It can no longer loosen anything you set in your own user settings:

| Setting or file                                                          | A workspace can still   | A workspace can no longer                                  |
| ------------------------------------------------------------------------ | ----------------------- | ---------------------------------------------------------- |
| `filemaker.enterprise.mode`, `enterpriseMode` in `filemaker.config.json` | turn enterprise mode on | turn it off                                                |
| `filemaker.enterprise.role`, `role` in `filemaker.config.json`           | lower the role          | raise it above your own user setting (default `developer`) |
| `filemaker.offline.mode`                                                 | turn offline mode on    | turn it off                                                |
| `filemaker.features.*.enabled`                                           | turn a feature off      | turn a feature on                                          |

Action: if you relied on a repository file to grant `admin`, to switch enterprise mode off or to switch a feature back on, set it in your **user** settings instead. `filemaker.secrets.fallback` and `filemaker.export.neutralizeFormulas` are read from user settings only too, and several settings are ignored in an untrusted workspace (see the settings reference).

**Toggle Offline Mode** now changes your user setting and reports the mode that is really in effect. A workspace `offline.mode: true` written by an older version stays on and the command says so; edit that workspace setting yourself.

### 2. Generated file names with spaces or punctuation have a hash suffix

A layout whose name has anything besides letters, digits, `_`, `.` and `-` now gets `<safe name>-<8 characters>.ts` under `<typegen output>/layouts/`. Layouts that used to collide on one file now get separate files. Action: regenerate, update imports, and delete the old generated files. Names are also escaped inside the generated code. Layout names containing `..` (for example `Q1..Q2`) work in snapshots and the offline cache.

### 3. CSV and Copy as table apostrophes

CSV exports (batch export and Query Builder) and **Copy results as table** put a leading apostrophe in front of text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return, for example `'=SUM(A1)`. Plain numbers and phone numbers are not changed. Action: if another program reads these files, strip a leading apostrophe there, or set `filemaker.export.neutralizeFormulas` to `false` in your user settings (JSON Lines exports never had it). Batch update skips the `recordId` and `modId` columns, so a CSV export of a layout with plain fields can be edited and imported back. Exports also contain related (`Table::Field`), calculation, summary and container columns, and import sends every column back: delete those columns before importing, and do not expect an export to restore old values for layouts that have them.

### 4. New prompts

You will now be asked before:

- running a **workspace plugin** (`.vscode/filemaker-plugins/`). The whole folder is hashed and the approval is remembered per workspace and content, so plugins you already use ask once. A folder with more than 500 files, more than 20 MB or a symbolic link is refused.
- **Start FM Web Preview Server** runs `npm install` and `npm run dev`.
- a Layout Mode **`runScript`** behavior runs a script.
- the connection wizard saves or tests credentials against an **address that came from `.filemaker/profile-template.json`**, or sends them to a remote **`http://`** address.
- you change a saved profile's **server address, proxy address or user name**: type the password (or API key) again. **Test Connection** uses a throwaway session and never touches the saved secrets.
- switching AI tools back on, and every AI write.

### 5. AI features are off by default

New commands (**Write AI Context**, **Set AI Access for Connection**, **Show AI Activity**, **Start New AI Session**, **Switch AI Tools Off or On**, **Start/Stop AI Server for External Tools**, **Copy MCP Config for Claude Code / Cursor**) and `filemaker.ai.*` settings. Profiles gain an optional `aiAccess` (`none` by default), which resets to none if you change the profile's server, user, database or API paths. Nothing is read by an AI tool until you set `filemaker.ai.enabled` in your user settings and choose a connection. A status bar item `AI: off` is shown on the right; selecting it explains why AI is unavailable, or asks before switching tools back on if you used the kill switch. Older extension versions drop the unknown `ai` entry from `disabledFeatures`; use `filemaker.features.ai.enabled` in the same files if a team still has older versions.

### 6. Create Record works; Delete Record needs the record-edit switches

The Record Editor's create mode lists the layout's fields, has a **Create Record** button and a confirmation, and shows the new record's ID. Editing, creating, deleting and uploading, and the Script Runner, now need a trusted workspace. **Delete Record** now also respects `filemaker.features.recordEdit.enabled` and the enterprise record-edit restriction, like saving does. Saving a record whose version changed since you loaded it is refused (error 306) and your edits stay in the form.

### 7. The FM Web live preview is not in the Marketplace build

The Marketplace package does not include the preview app template, so **Start FM Web Preview Server** and **Generate FM Web Next.js App** are hidden from the Command Palette (invoked another way they say "not available in this installation") and need the repository. Layout Mode and metadata sync are unchanged. For repository users the preview now sends its bridge token, and previously generated apps get their managed files refreshed (an edited copy is left alone with a warning).

### 8. Other behavior to know about

- A server address with a user name or password in it (`https://user:pass@host`) is rejected. A saved profile that has one stays in the list so you can fix it.
- `.filemaker/profile-template.json` is ignored in an untrusted workspace and no longer locks the server address (only the database and API paths).
- `filemaker.typegen.outputDir` is ignored in untrusted workspaces and rejects drive-relative paths such as `D:folder`.
- For repository users of the FM Web preview, the bridge enforces your limits: record changes and script runs follow offline mode, the record-edit and script-runner switches, and the enterprise role.
- A Layout Mode `runScript` behavior needs a trusted workspace, the script runner on, offline mode off and a policy that allows scripts, and it asks for confirmation naming the script, parameter and connection.
- Enterprise `disabledFeatures` and role handling are restrict-only (see section 1).

### Smaller changes

- A find that matches nothing returns an empty result instead of an error.
- Parallel requests share one session renewal.
- Logs and error details hide more secrets.
- **Certificates.** The wizard shows a server's certificate (subject, issuer, names, dates, SHA-256) and, if you agree, trusts exactly that certificate for the connection (a pinned fingerprint stored in the profile, never from a workspace file). A different certificate later fails with **Review and re-trust**; an expired pinned certificate is refused unless you accepted that in the dialog; a pinned connection is never made through an HTTP proxy (exclude the server from the environment, VS Code or system proxy). A custom CA file under **Certificates (advanced)** is added to your computer's certificates. FileMaker Server's default certificate has no host names, so it needs the trust dialog, not a CA file. A pin is trust on first use of one fingerprint: compare it with your administrator's before you trust it; it detects a later change but does not prove who presented the certificate the first time. No released version had an "Allow self-signed certificate" checkbox, so nothing to migrate from 1.3.0; profiles that already carry the older hand-edited `allowSelfSigned` keep working with a persistent warning and an offer to convert. Pins work on direct routes with all four `http.proxySupport` values, including `override`, and refuse a required proxy with `PIN_THROUGH_PROXY`. CA-only profiles retain their previous certificate handling and proxy routing. The older `allowSelfSigned` goes direct when no environment proxy applies and skips every check when its agent is used; behind an environment proxy its previous CONNECT route and possible host-agent replacement are unchanged. A trusted fingerprint takes priority over both a CA file and the older flag.
- **Passwords and sign-in.** After FileMaker rejects the saved account or password (error 210 to 214, or 1703) the extension no longer signs in again by itself; edit the connection, or run **Connect** or **Test Connection**, to resume. With no free Data API sessions (956) automatic sign-ins back off from 30 seconds to 5 minutes. A rejected sign-in on a FileMaker Cloud host says Cloud uses a Claris ID, which the extension does not support (ask Claris or your administrator whether your tenant also accepts an account name and password).
- **Clearer errors.** Connection failures say what happened and what to do; a reply that is not Data API JSON gets its own message; redirects are not followed; "no records" is recognised by FileMaker code 401 (verified as HTTP 200 with empty data on a real FileMaker Data API Engine, 2026-10-21; older/other versions may use another status, so any status with code 401 stays accepted); a script error returned with a saved, created or deleted record is shown next to the success.
- **Test Connection** is a ladder (Data API and certificate, database list, sign-in) and the status bar shows the real state of the last request.
- **Batch update** carries on past records your account cannot change (error 200) and stops only when the account cannot update at all (9, 205, 207 or rejected credentials).
- **Settings:** every setting description starts with one of three badges, and **FileMaker: Show Effective Settings** shows the value in effect and why a workspace value is ignored. Nothing was renamed and no enforcement changed.
- **About / Show Version** shows the version and build, with **Copy for bug report**.
- Virtual workspaces (such as github.dev) are not supported.
- Release builds ship minified code without source maps (they are attached to each GitHub release), and `THIRD_PARTY_NOTICES.txt` is included.

### Rolling back

Install the previous version from the Extensions view (**Install Specific Version...**) or from a [release](https://github.com/SureForgeTech/sureforge-fm-data-api/releases) (only tagged versions have one). Your data is not migrated, so nothing needs to be undone, except the renamed generated files (regenerate them) and the `aiAccess` field (older versions ignore it).

## v1.2.0 to v1.3.0

- The unused `filemaker.telemetry.enabled` setting was removed. The extension has never collected telemetry. Delete the setting from your settings files; it did nothing.
- Published under the **SureForgeTech** publisher: the extension ID is `SureForgeTech.filemaker-data-api-tools`. If you install from the command line or list it in `.vscode/extensions.json`, use that ID.
- Webview Content Security Policy nonces use the operating system's random number generator.

## v1.1.0 to v1.2.0

- Settings were grouped. Old `filemakerDataApiTools.*` names (`logLevel`, `requestTimeoutMs`, `defaultApiBasePath`, `defaultApiVersionPath`) still work but are deprecated in favor of `filemaker.logging.level`, `filemaker.requestTimeoutMs`, `filemaker.defaultApiBasePath` and `filemaker.defaultApiVersionPath`. A more specific value wins whichever name it uses. A one-click migration is offered. A hand-edited non-string value for a path setting falls back to the default.
- **Export Connection Profiles** and **Import Connection Profiles** were removed. They never worked. Share a [profile template](./docs/USER_GUIDE.md#profile-templates-for-a-team) and saved queries instead.
- Query Builder paging uses FileMaker's 1-based offsets: **Start at record** 1 is the first record.
- Commands moved to a `FileMaker` category with clearer titles, so search for the new title in the Command Palette.

## v1.0.0 to v1.1.0

- The connection wizard replaces the old quick-pick flow. Existing profiles work without change.
- Many commands are hidden from the Command Palette until they apply (a profile exists, a snapshot exists, enterprise mode or `filemaker.advanced.powerUserMode` is on). Nothing was removed.
- Legacy `filemakerDataApiTools.*` settings were deprecated in favor of `filemaker.*`.
- A first-run walkthrough opens once.

## v0.9.0 to v1.0.0

Production release. No breaking changes.

## Older versions

For 0.x, see the [Changelog](./CHANGELOG.md).
