# Use cases and templates: what the extension gives a FileMaker developer on the first day

Prepared 2026-11-20 against `main` at `3c3a931` (extension 1.9.1), updated 2026-12-03 against
`main` at `f7b8b28` (issue #661): the Claris Studio comparison is no longer inherited — it is one
sourced account below. This is the companion to
[`docs/UX_INVENTORY.md`](./UX_INVENTORY.md): that document counts the entry points and proposes the
primary journey, and it maps the extension against Claris Studio as a whole. **This document covers
the part that is still open**: which web activities a FileMaker developer can build today, which
templates exist for them, what is missing for the two audiences that matter, and what the smallest
next steps are.

Every number below is measured from the sources at `3c3a931` and says how to reproduce it
(the Claris Studio account at the end is measured against `f7b8b28`, 2026-12-03). The
proposals at the end are the decisions this document is asking for; one of them was delivered the
same day, and is marked as such.

The comparison with Claris Studio used to be inherited from `docs/UX_INVENTORY.md`, which states
that it "was not checked against Claris's own documentation, which was not reachable here". That
disclosure is retired: the section [What Claris Studio offered on the web, and where this extension
stands](#what-claris-studio-offered-on-the-web-and-where-this-extension-stands) is now the one
account the epic asks for, read against Claris's own help and product pages on 2026-12-03, with the
sources named and what could not be checked said plainly.

## The two questions behind this

1. **"There are too many commands."** — measured and answered in `docs/UX_INVENTORY.md`: 82 commands
   are declared, and the FileMaker home now names every one of them and has a filter box to find
   them (pull requests #593 and #595). The palette itself was shortened to the everyday set the
   same day (pull request #596): a connected user now sees 30 entries instead of 58 (31 once a
   schema snapshot is saved). The rest of the palette sits behind
   `filemaker.advanced.powerUserMode`, and three commands stay out of the palette on purpose.
   ```console
   $ node -e "const p=require('./extension/package.json').contributes;const m=new Map(p.menus.commandPalette.map(e=>[e.command,e.when]));const always=p.commands.filter(c=>!m.has(c.command));const withProfile=p.menus.commandPalette.filter(e=>e.when==='filemaker.hasProfiles');console.log(always.length+withProfile.length)"
   30
   ```
   One of that document's five proposals is still open: giving the publish step a name. This
   document does not repeat that work.
2. **"There is no out-of-the-box experience, and no templates that get a user productive within
   minutes."** — this document. The short answer: the _form_ half of that now exists, and the
   _audience_ half does not.

## What a new user can do today, in order

| Step                         | What it is                                                                                                                                                                                                      | Where it lives                                                                                                   | First result                                                                                                                                           |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Add a connection          | The wizard offers to test the server before saving it (the default policy warns rather than blocks); the password stays in the OS keychain                                                                      | `extension/src/webviews/connectionWizard/`                                                                       | one form                                                                                                                                               |
| 2. Pick a starter            | Five starters, each a complete form with invented data                                                                                                                                                          | `shared/src/intake-starters.ts`                                                                                  | one click                                                                                                                                              |
| 3. Edit the form             | Title, description, submit and success text, branding, and each field's label, type, help text, required rule, maximum length and choices — without editing JSON                                                | `extension/src/webviews/fmWebApp/`                                                                               | one screen                                                                                                                                             |
| 4. Preview it                | A private browser preview with invented data; no FileMaker server, no credentials                                                                                                                               | `extension/src/services/fmWebPreviewProcess.ts`                                                                  | each preview copies the bundled template into a fresh folder, installs its dependencies from npm and starts a local server, so it waits on the network |
| 5. Save to FileMaker         | A native confirmation names the connection, server host, database, layout and fields; **Enable FileMaker saves** makes the preview write real records                                                           | `extension/src/commands/fmWebProject.ts`; the write path is `extension/src/services/fmWebRegistrationService.ts` | one confirmation                                                                                                                                       |
| 6. Publish it for the public | **Prepare for publishing** (a Build a Portal picker entry) writes the app, `DEPLOY.md` and `.env.example` for one Node.js runtime; the operator deploys that on their own host and it works with VS Code closed | `extension/src/commands/fmWebProject.ts`; the deployed write path is `runtime-next/lib/filemaker-deploy.ts`      | one deployment folder                                                                                                                                  |

**Steps 2 to 4 need no connection at all**: "Try sample fields" starts immediately with invented data,
and the wizard offers to add a connection and resumes when one exists. Step 5 needs a saved
connection, because it is the step that writes real records.

Reproduce the starter list (each starter is one `schemaVersion: 1, id: '…'` definition):

```console
$ grep -n "schemaVersion: 1, id:" shared/src/intake-starters.ts
36:    schemaVersion: 1, id: 'event-registration', environmentId: 'sample',
57:    schemaVersion: 1, id: 'feedback-request', environmentId: 'sample',
78:    schemaVersion: 1, id: 'service-inquiry', environmentId: 'sample',
99:    schemaVersion: 1, id: 'appointment-request', environmentId: 'sample',
121:    schemaVersion: 1, id: 'application', environmentId: 'sample',
```

The five starters are **Event Registration**, **Feedback or Request Form**, **Service Inquiry**,
**Appointment Request** and **Application**. Each one is entirely synthetic: its own fields, its own
copy, and it opens in the visual editor and previews with invented data, so a developer can see a
working form before they have a server.

Implementation follow-through (2026-12-12): five more starters bring the set to ten - **Contact
Form**, **Support Ticket**, **Membership Sign-up**, **Suggestion Box** and **RSVP**. They are the
first starters to use what the form gained after this document was written: radio buttons and
checkboxes, a field shown only when another answer calls for it, a form in steps, and a public
list and detail page. The counts and the starter list above are the ones measured at `3c3a931`;
`grep -n "^  { id: '" shared/src/intake-starters.ts` lists today's twelve (**Project Tracker** and **Directory** came on 2026-12-23). Three rows further down
are overtaken by them: a contact page has its own starter (Contact Form, which also asks for a
message), the multi-step form (proposal 2) is delivered - Membership Sign-up is the two-step
starter - and Suggestion Box publishes a public list and detail page.

## What a starter is, and what it is not

A starter is an `IntakeDefinition` (`shared/src/intake.ts`): a title, a description, a submit label, a
success message, branding, and a list of fields. A definition may also carry steps (`pages`),
record pages (`views`), related rows and a confirmation email. The generated app is one form
(`runtime-next/app/intake/[id]`) with one submit — in steps when the definition has pages — and the bridge
(`runtime-next/app/api/bridge/[route]/route.ts`) offers `find`, `getRecord`, `editRecord`,
`createRecord`, `deleteRecord` and `runScript`.

So the shape every starter has today is:

> **one anonymous visitor, one submit, one record** — a real FileMaker record once
> FileMaker saves are enabled, and an invented receipt before that. One starter adds steps, and
> another adds public record pages.

That shape covers a large part of what people build, and it is the shape Claris Studio's "Publish to
Web" users built by hand for simple forms. It does not cover the rest.

## The use cases, by audience and shape

Two audiences, and the second one is the gap.

### Audience 1: an anonymous visitor (someone who has never used the solution)

This is what the starters serve, and it is well covered for the single-page form.

| Activity                                                        | Covered today                      | Notes                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Register for an event                                           | **Yes** — Event Registration       | The canonical case: a name, an email, a choice, a note                                                                                                                                                                                                |
| Send feedback or a request                                      | **Yes** — Feedback or Request Form | The general-purpose one                                                                                                                                                                                                                               |
| Ask for a service                                               | **Yes** — Service Inquiry          | The choice carries the kind of request                                                                                                                                                                                                                |
| Book an appointment                                             | **Yes** — Appointment Request      | The date and time are fields, not scheduling                                                                                                                                                                                                          |
| Apply for something                                             | **Yes** — Application              |                                                                                                                                                                                                                                                       |
| A contact page with a name, an email and a message              | **Yes** — Contact Form             | It asks for a message as well as the two contact fields. Note that a starter is the app's identity: choosing the same starter again reopens that app rather than making a second one                                                                  |
| A multi-step form (attendee, then payment, then a T-shirt size) | **Yes** — Membership Sign-up       | Two steps, and no payment: the definition carries a `pages` list and the form moves through them in order. Payment is still out of scope, as the last row says                                                                                        |
| A form with a file upload (a CV, a photo)                       | **Yes** — a `file` field           | The `file` kind takes a size limit and an accept list; the server stages the file and stores it in the mapped container field                                                                                                                         |
| A public list or directory of records                           | **Yes** — Suggestion Box           | Its record pages are public and carry no filter, so once it is published they show every record on the layout the form is mapped to - not only the submissions, up to the 10,000-record walk ceiling. The form editor can set them to signed-in staff |
| A confirmation email after submitting                           | **Yes** — when the form sets one   | The intake route sends it through the host's mail relay when the definition carries a `confirmation`                                                                                                                                                  |
| Taking a payment                                                | **No**                             | Deliberately: the roadmap places payment in phase 2                                                                                                                                                                                                   |

Intake choice fields support a drop-down, radio buttons for one answer, or checkboxes for several answers. Choose the style in the form editor. Existing forms keep their drop-downs. Checkbox answers are stored with FileMaker carriage returns and shown with commas on record pages; a required checkbox field needs at least one answer. FileMaker value-list divider lines (`-`) are left out of the choices.

### Audience 2: a remote user who signs in (a colleague, a customer, a portal user)

This is the audience the user's question names, and **nothing in the extension served it when
this section was first written (2026-11-20)** — since 2026-12-01 the staff review area serves the
first shape of it (see the follow-through below).

Implementation follow-through (2026-12-01): the staff review area now serves it in the first shape: a signed-in list, one-record edit and CSV export over the form's own mapped fields, in the preview with FileMaker saves enabled. Multi-user accounts, roles and the list-detail/Kanban views remain open.

| Activity                                        | Covered today                     | What it would need                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A user signs in and sees only their own records | **No**                            | A user session the extension does not have: the runtime adds one shared token (`X-FM-Bridge-Token`) on the server side and the bridge writes with the developer's own FileMaker account, so every request is the developer's account. The browser never holds that token — it is authenticated by the preview session cookie |
| A user edits a record they own                  | **No**                            | The same, plus an ownership rule the extension cannot enforce                                                                                                                                                                                                                                                                |
| A staff member sees a queue of requests         | **Partly now** (since 2026-12-01) | The staff review lists the submissions and opens one for editing; a status field and board are ticket #664                                                                                                                                                                                                                   |

The reason is structural and deliberate, not an oversight. The preview is private and the bridge holds
the FileMaker credentials, which are the right properties for a developer's own tool. But the
generated app was not publishable as it stood on 2026-11-20: `runtime-next/proxy.ts` answered `403 Preview Host is
not allowed.` for any host other than `127.0.0.1:3000` or `localhost:3000`, and both FileMaker
write paths — the intake adapter (`runtime-next/lib/filemaker-intake-adapter.ts`) and the bridge's
record routes (`runtime-next/app/api/bridge/[route]/route.ts`) — need the extension's loopback
bridge, that is, a running VS Code window. The repository says the same: "The localhost
bridge is a developer preview service, not a public backend" (`docs/PORTAL_BUILDER_JOURNEY.md`) and
"The preview remains private and local; it is not a published FileMaker backend"
(`extension/docs/USER_GUIDE.md`). The roadmap makes it a requirement rather than a property: "A
public website must not depend on a running VS Code window or the local development bridge"
(`docs/ROADMAP.md`).

A signed-in user was therefore a **publishing** problem, not a template problem on 2026-11-20 (the
follow-through below says what changed). The roadmap places
hosting and deployment in phase 1, capability 4, and customer authentication with per-customer
authorisation in phase 3.

**Consequence for planning:** "a use case for remote regular users" is not a template that can be
added to `shared/src/intake-starters.ts`. It is a different product: a hosted app with its own
sign-in, its own data boundary and its own deployment. A starter added today would either promise
something the extension cannot keep (per-user data) or quietly be an anonymous form with a
different name.

Implementation follow-through (2026-12-03, against `main` at `f7b8b28`): the structural paragraph
above is overtaken in part. The generated app is publishable now: **Prepare for publishing** writes
the deployment folder with `DEPLOY.md` and `.env.example` for one Node.js runtime
(`extension/src/commands/fmWebProject.ts`), and the deployed portal reads and writes FileMaker
through the server-side Data API adapter (`runtime-next/lib/filemaker-deploy.ts`) with
`FMWEB_DATA_API_URL` and a least-privilege account, so it keeps working with VS Code closed. The
second half of the paragraph stands: there is still no per-visitor identity, and "a user signs in
and sees only their own records" remains Phase 3 work, not a template.

## What Claris Studio offered on the web, and where this extension stands

One account (issue #661, written 2026-12-03 against `main` at `f7b8b28`), replacing the inherited
comparison that stood here before. Every Studio fact below is a **documentation fact**, read from
Claris's own pages on **2026-12-03**; no Studio instance was exercised. Repository facts are
reproducible from the file and line given.

### Claris Studio's current status

**Claris Studio will be discontinued on March 15, 2027.** The banner on Claris's own product page
(read 2026-12-03) says: "Claris Studio will be discontinued on March 15, 2027. We'll support you
through the transition." — `https://www.claris.com/studio`, linking the notice at
`https://support.claris.com/s/answerview?anum=000049208` (the answer's body renders with
JavaScript and could not be read here; the product-page banner is the source for the statement).
The notice was read in a browser on 2026-12-23: existing links work until that date, then stop, and
all Studio data is deleted. [Moving from Claris Studio](../extension/docs/MOVING_FROM_CLARIS_STUDIO.md)
is the page for customers. A staff dashboard and a staff timeline have been added since this account.
Nothing in this table depends on the date, but it sets the epic's clock: developers are moving off
Studio before March 2027.

### Sources (each read 2026-12-03)

Claris's own help, `https://help.claris.com/en/studio-help/content/`:

- `views-and-hubs.html` — the view types and hubs
- `overview-of-claris-studio.html` — what Studio is; sharing with team members and the public
- `about-user-roles.html`, `team-management.html`, `work-with-groups.html` — who can do what
- `data-filter-access-control.html` — record-level access control
- `external-idp-auth.html` — single sign-on with an external identity provider
- `studio-fields-that-work-in-apps.html`, `whats-new.html` — field types, attachment fields
- `branching-pages.html`, `object-visibility-and-value.html`, `custom-views.html` — form behaviour
- `import-data-into-claris-studio.html`, `project-management-starter-views.html`,
  `filemaker-data-sources-in-claris-studio.html`, `quick-start.html`, `views.html` — data movement,
  starters, FileMaker interop

Plus `https://www.claris.com/studio` (product and status page) as cited above.

**What could not be checked:** no Studio account was used (this is documentation, not hands-on);
the support notice's body (JavaScript-rendered); and whether anything outside Studio — for example
a Claris Connect flow — was the way users got an email after a submission. The guide pages fetched
(every page fetched — the 17 named above plus the guide's index shell — contain no occurrence of
"notif", including the whole What's new page), so Studio appears to
have had no built-in notification, but that is a searched-and-not-found, stated as such.

### Views

Claris's own words (`views-and-hubs.html`): "Team managers can create these types of views:" —
Spreadsheet, Form, List-detail, Kanban, Dashboard, List, Gallery, Timeline, Calendar. A **hub** is
"a collection of views shared by a team manager" (`views-and-hubs.html`), and
`overview-of-claris-studio.html` adds: "Think of a hub as an app in Claris Studio—a collection of
views and data for a specific purpose and for a specific group of people to use."

| Studio view (use case)                                                                                                                            | In this extension                                                                                                                                                                             | Evidence in this repository                                                                                                            | Verdict                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Form** — "This multi-page web form lets you easily collect data, such as registration for events, opinion surveys, customer feedback, and more" | A published form with the fields the developer maps; ten starters (the five originals plus Contact Form, Support Ticket, Membership Sign-up, Suggestion Box and RSVP)                         | `shared/src/intake-starters.ts`; `runtime-next/app/intake/[id]/intake-form.tsx`; `extension/src/commands/fmWebProject.ts:86` (publish) | **Covered** — the multi-page half is delivered by Membership Sign-up                                                                    |
| **Spreadsheet** — rows and columns; "Sort, filter, group, chart, and summarize… import and download data as CSV"                                  | The staff list shows the form's submissions as rows over the mapped fields and exports them as CSV; no sorting, grouping, charting, summaries or CSV import                                   | `runtime-next/app/staff/[id]/staff-app.tsx`; `runtime-next/lib/filemaker-staff-adapter.ts` (the CSV)                                   | **Partly**                                                                                                                              |
| **List-detail** — "records into a list, where you can select a record to review or modify"                                                        | The staff area is a list plus one-record edit (with the record version guarding the write), and a form can publish public record pages at `/portal/<id>` and `/portal/<id>/record/<recordId>` | `runtime-next/app/staff/[id]/staff-app.tsx`; `runtime-next/app/portal/[id]/`                                                           | **Partly** — public list/detail is delivered; ticket #664 (staff list-detail)                                                           |
| **Kanban** — "graphically track the progress of your work"; can be made from a spreadsheet or form view                                           | Nothing; the status board in #664 builds it (cards grouped by a status field, moving a card writes the field)                                                                                 | `runtime-next/app/staff/[id]/` holds one screen                                                                                        | **Missing** — ticket #664                                                                                                               |
| **Dashboard** — "visually compelling charts and summaries… at-a-glance insights" (`views-and-hubs.html`)                                          | Nothing                                                                                                                                                                                       | — (no epic ticket)                                                                                                                     | **Deliberately deferred** — charts over submissions belong with Phase 2's connected websites (`docs/ROADMAP.md`), not the intake portal |
| **List** — named groups; "drag records from one group to another" (the planning board)                                                            | Nothing; #664's status board is the same shape (columns by status, drag to change the field)                                                                                                  | ticket #664                                                                                                                            | **Missing** — ticket #664 covers the case                                                                                               |
| **Gallery** — "images, videos, and PDF files… as cards"                                                                                           | Nothing; a media showcase needs more than the form's `file` field                                                                                                                             | `shared/src/intake.ts` (a `file` kind for forms; no gallery surface)                                                                   | **Deliberately deferred** — a media showcase is Phase 2 surface; revisit after #666                                                     |
| **Timeline** — "drag or resize time bars to change the start and end dates of a record" (`views-and-hubs.html`)                                   | Nothing                                                                                                                                                                                       | — (no epic ticket)                                                                                                                     | **Deliberately deferred** — scheduling surface beyond the intake portal; Phase 2 territory (`docs/ROADMAP.md`)                          |
| **Calendar** — data "as events on a calendar"                                                                                                     | Nothing; the Appointment Request starter stores a date, it does not schedule                                                                                                                  | `shared/src/intake-starters.ts` (date fields)                                                                                          | **Deliberately deferred** — scheduling is not an intake-portal capability                                                               |
| **Custom views** — "divided into multiple frames, each displaying a different subview" (`overview-of-claris-studio.html`)                         | Nothing                                                                                                                                                                                       | — (no epic ticket)                                                                                                                     | **Deliberately deferred** — composite pages belong with Phase 2 (`docs/ROADMAP.md`)                                                     |

### Form behaviour

| Studio capability                                                                                                                                                          | In this extension                                                                                                                                                                                                                                                                      | Evidence                                                                                                                        | Verdict                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Multi-page forms and branching page workflows** (`branching-pages.html`; "multi-page web form" above)                                                                    | Steps: the definition carries a `pages` list and the form moves through them in order. Page-level branching is not offered                                                                                                                                                             | `shared/src/intake.ts` (`pages`); `runtime-next/app/intake/[id]/intake-form.tsx`                                                | **Partly** — pages are delivered; page-level branching is named in #660 as a follow-on                                                      |
| **Object visibility and value** (`object-visibility-and-value.html`) — "conditionally set the visibility of the object, its value, or both" (Show/Hide and Value controls) | `showWhen` rules cover the hide half: the editor sets them, the form hides the field and omits it from the submission, the server drops it from a crafted POST. There is no "set the value from another answer", and a hidden field is never required (`shared/src/intake.ts:104-106`) | `shared/src/intake.ts:39-42`; `runtime-next/app/intake/[id]/intake-form.tsx`; `runtime-next/app/api/intake/[id]/route.ts:47-50` | **Partly** — one rule kind, one dependency level; Studio's value-setting and a conditional required rule are not offered (recorded on #660) |
| **Pre-filled form links** — "Create Link for Pre-Filled Form… For Record Set, choose the spreadsheet" (`whats-new.html`)                                                   | Nothing                                                                                                                                                                                                                                                                                | —                                                                                                                               | **Deliberately deferred** — needs a record-set-to-link pipeline; recorded on #660 as an idea, not in the epic's tickets                     |
| **Starter views** (`project-management-starter-views.html`) — ready-made views to start from                                                                               | Twelve ready-made form starters                                                                                                                                                                                                                                                        | `shared/src/intake-starters.ts`                                                                                                 | **Covered** for forms                                                                                                                       |

### Sharing, accounts and access

| Studio capability                                                                                                                                                                                                                        | In this extension                                                               | Evidence                                                                                          | Verdict                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Public sharing by link, no sign-in** — "turn on public sharing in that view and copy the sharing link… Anonymous users are anyone you've given a view's public sharing link to. They don't sign in" (`overview-of-claris-studio.html`) | The published portal is exactly this: an anonymous form at a link               | `runtime-next/app/intake/[id]/page.tsx`; publish path in `extension/src/commands/fmWebProject.ts` | **Covered**                                                                                                                             |
| **Team sign-in and two roles** — "a team has two user roles: team members… team managers" (`about-user-roles.html`)                                                                                                                      | One staff sign-in (shared secret → revocable server-side session); no roles yet | `runtime-next/lib/staff-session.ts`                                                               | **Partly** — ticket #664 adds accounts and view-only / edit roles                                                                       |
| **See or edit control on shared views** — "For any type of view other than a form, you can control whether users can only see the data or can edit it as well" (`overview-of-claris-studio.html`)                                        | The staff edit writes with the record version; no view-only mode yet            | `runtime-next/app/staff/[id]/staff-app.tsx`                                                       | **Partly** — ticket #664                                                                                                                |
| **Record access by data filters** — "End users can only view, modify, and delete their own data… protected through server-side filtering" (`data-filter-access-control.html`)                                                            | Nothing; the roadmap defers per-visitor identity to Phase 3                     | `docs/ROADMAP.md` Phase 3 ("customer authentication")                                             | **Deliberately deferred** — this is the "see only my own records" case; Studio had it, this extension does not yet, by roadmap decision |
| **Groups** for hub access (`work-with-groups.html`)                                                                                                                                                                                      | Nothing                                                                         | —                                                                                                 | **Deliberately deferred** — belongs with the account model of #664 and beyond                                                           |
| **External identity provider, SSO** (`external-idp-auth.html`, SAML/OIDC)                                                                                                                                                                | Nothing                                                                         | —                                                                                                 | **Deliberately deferred** — Phase 3 identity work                                                                                       |

### Fields, files and data

| Studio capability                                                                                                                                                                                                                                                                                                                                                                      | In this extension                                                                                                                                          | Evidence                                      | Verdict                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Attachment fields** — files in a record; "The size limit of files in attachment fields has been increased from 5 to 10 MB" (`whats-new.html`); attachments also appear in the revision-history and copy-paste notes                                                                                                                                                                  | A form can collect one file per file field; attachments on a record (revision history, notes) are not offered                                              | `shared/src/intake.ts` (`file`)               | **Partly** — the form file field is delivered; ticket #666 stays in scope for record attachments |
| **Field types** — Studio "has more field types" than FileMaker (`overview-of-claris-studio.html`), among them short text, long text, rich text, comment, number, drop-down, checkboxes, single choice, date, time, timestamp, phone, email, signature, currency, user, calculation, ranking, rating, address and attachment (`studio-fields-that-work-in-apps.html`, `whats-new.html`) | The intake kinds (text, email, number, date, textarea, select, file) cover the common form fields; phone, currency, signature and the rest are not offered | `shared/src/intake.ts`                        | **Partly** — each new kind is its own small increment; recorded on #660                          |
| **CSV import and download** (`views-and-hubs.html`, `import-data-into-claris-studio.html`)                                                                                                                                                                                                                                                                                             | Download only (the staff CSV export)                                                                                                                       | `runtime-next/lib/filemaker-staff-adapter.ts` | **Partly** — import into a form's data is not offered                                            |
| **FileMaker interop** — Studio tables link into FileMaker Pro as a data source (`filemaker-data-sources-in-claris-studio.html`; the pro-help pages read earlier)                                                                                                                                                                                                                       | The extension is the other direction: FileMaker is the home of the data, and the portal writes to it                                                       | `runtime-next/lib/filemaker-deploy.ts`        | **Covered** (the opposite direction, which is this product's premise)                            |

### Automation and notifications

| Studio capability                                                                                      | In this extension                                                                                                                                                                                                                                                                   | Evidence                                                                                                                                                                                           | Verdict                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Notification after a submission** (email to the visitor)                                             | A form can send a confirmation email to the visitor through the host's mail relay                                                                                                                                                                                                   | `runtime-next/lib/confirmation.ts`; `runtime-next/lib/mail.ts`                                                                                                                                     | **Covered** for the confirmation email — and not a Studio feature either. Anything beyond it (ticket #665) is not offered                                         |
| **Calculation and automation engine** — "spreadsheet-like formulas" (`overview-of-claris-studio.html`) | Business logic stays in FileMaker — but the honest picture has a gap: the PREVIEW can run an approved FileMaker script through the extension's bridge, while a **deployed** portal cannot (the bridge is a preview surface and the server-side Data API adapter has no script path) | `runtime-next/app/api/bridge/[route]/route.ts` (`runScript`, refused under `deployMode()`); `runtime-next/lib/filemaker-deploy.ts`; `docs/ROADMAP.md` Phase 1 (an approved post-submission script) | **Deliberately deferred, with a recorded gap** — the roadmap's approved post-submission script has no deployed path yet; recorded on #660 and it matters for #667 |

### What this account changes for the epic

- **The order of the remaining tickets stands**: #662 (multi-step), #663 (list/detail), #664 (staff
  list-detail, board, accounts), #665 (confirmation email), #666 (file upload), #667 (the
  end-to-end journey, last). Nothing read here justifies reordering. Four of the capabilities this
  section lists as missing have since been delivered - multi-step pages, a public list and detail
  page, a form's confirmation email and the form file field - and the rows above say which; the
  rest of the list is unchanged.
- **#666 (file upload) stays in scope.** Its condition was that this research show Studio users
  relied on file fields. The evidence: attachment fields are a maintained Studio field type whose
  size limit Claris raised from 5 to 10 MB in a release, and attachments carry their own caveats in
  the revision-history and copy-paste notes. The evidence shows the feature existed and was
  maintained; that users _relied_ on it is the judgement the epic's rule asks for, and it is left to
  the owner on #660 in those words. The roadmap's
  deferral of "sensitive-document uploads" is respected by #666's own constraints (developer-set
  size and type limits enforced on the server, files never publicly readable, staff-only retrieval).
- **#665 (confirmation email) is an improvement, not a replacement**: no notification feature was
  found in Studio's guide. A form's confirmation email has since been delivered
  (`runtime-next/lib/confirmation.ts`, sent through the host's mail relay); the ticket's own
  "why" — a confirmation is a basic expectation — still stands for anything beyond it.
- **Deliberately deferred, with the reasons in the rows above**: dashboard, gallery, timeline,
  calendar, custom views (Phase 2 surface), pre-filled form links, page-level branching, groups,
  external IdP sign-in, per-visitor "own records" access (Phase 3, a roadmap decision), CSV import,
  further field kinds, the calculation engine. These are recorded on #660 as the epic's leftovers.
- The clock matters: Studio is discontinued on **2027-03-15**, so this epic is a migration path,
  and that is the argument for finishing the tickets in their given order.

## The proposals, smallest first

Each names the check that would show it worked. The ones marked **Done** were delivered; the rest
are the decisions this document is asking for.

1. **Let a developer go back to invented data.** A developer who picked a starter, then "Use
   FileMaker fields", has no way back to the invented-data preview: the editor's source switch offers
   only "Choose FileMaker fields" and "Draft form from a prompt", and the **Create FM Web App**
   command's own data-source picker — "Try sample fields", "Use FileMaker fields", "Draft form
   from a prompt" — is skipped once the app is saved. Everything else about this path already works:
   the starter's copy is kept while the real field names are used
   (`extension/src/services/fmWebAppModel.ts`), and the editor shows the real name beside each field.
   _Acceptance:_ a developer with a connection picks a starter, uses their own fields, and can
   switch back to the invented-data preview without starting over; the saved app is unchanged until
   they save it.
   _Size:_ small. It touches the source switch in the form editor and the app's source state.
2. **A multi-step starter.** **Done:** the definition carries `pages` (with its migration), the
   generated app steps through them, and Membership Sign-up ships as a two-page starter. One
   submission still writes one record with every field.
   _Size:_ medium. It is a schema change, which the definition has not done before.
3. **A template for the "remote regular user" case.** Not a starter. It needs a hosted app with its
   own sign-in and its own data boundary, and the extension cannot hold a user's session for a
   deployed app.
   _Acceptance:_ none can be written inside this extension today. The honest step is to decide
   whether the extension is the tool for that case at all, or whether it should hand the developer
   the pieces (the generated app, the bridge contract, the field mapping) and let them publish.
   _Size:_ large, and it is a product decision, not a task.
4. **Shorten the Command Palette to the everyday set.** The third proposal in `docs/UX_INVENTORY.md`.
   _Acceptance:_ a connected user sees the everyday set; the rest stay behind the power-user setting
   and in the home.
   **Done the same day:** pull request #596 kept the palette to the everyday set; the other commands
   stay in the home and behind the power-user setting, so no capability was removed.

## What this document does not claim

- No usability study with developers was run. The numbers are measured from the manifest and the
  sources, and the readings of the flow — including the "where a first-time user loses the thread"
  list in `docs/UX_INVENTORY.md` — are not observations.
- No public deployment was exercised. Every number above is a count taken from the manifest or the
  sources; nothing was measured against a running server.
- The Claris Studio account is read from Claris's own help and product pages on 2026-12-03 (named
  in that section); **no Studio account was exercised** — every Studio fact is a documentation
  fact, and the things that could not be checked are said plainly there.
- The real-server checks in `docs/FILEMAKER_FAILURE_MODES.md` still stand.
