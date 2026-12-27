# Security and credentials for a generated portal

This page is for the person who runs a portal that FileMaker Data API Tools generated. It
answers four plain questions: where the passwords live, what the portal keeps, what it sends
and writes down, and how to change a password when you have to.

It describes a portal that runs on your own web host (the one the bundle's `DEPLOY.md`
describes). The private preview inside VS Code is a different thing and is not covered here.

Every setting named below appears in the bundle's `.env.example` file, which lists the names
without any values.

## Where the passwords live

| Password                                                                                       | Where it is kept                                                                                                                                                         | Who can read it                   |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| The portal's FileMaker account (`FMWEB_DATA_USERNAME` / `FMWEB_DATA_PASSWORD`)                 | The environment of the process that runs the portal, on your web host                                                                                                    | The account that runs the website |
| The staff sign-in secret (`FMWEB_STAFF_SECRET`, and the secrets inside `FMWEB_STAFF_ACCOUNTS`) | The same host environment                                                                                                                                                | The account that runs the website |
| FMWEB_STAFF_EMAILS                                                                             | The address each named account signs in with: `alice=alice@example.com,bob=bob@example.com`. The address belongs to the account, so a request may only pick the account. |
| FMWEB_STAFF_EMAIL_SIGNIN                                                                       | Set to `1` to offer sign-in by a one-time code. It stays off unless the mail settings are there as well.                                                                 |
| The mail relay account (`FMWEB_MAIL_USER` / `FMWEB_MAIL_PASSWORD`)                             | The same host environment                                                                                                                                                | The account that runs the website |

Three rules keep them out of sight:

- **The exported bundle holds no secrets.** As it ships, the bundle the extension exports -
  `DEPLOY.md`, `.env.example`, `portal.meta.json` and the whole `runtime-next` tree - carries
  names and empty values, never real ones. The `.env.example` file is a list of names to copy,
  not a place to fill them in. That is a statement about the bundle as it ships, and it stops
  being true on the server: there, a `portal.env` with the real values in it sits beside the
  running portal. Where that is depends on how the portal was put there. **Publish Your Portal**
  keeps one in a release folder under `~/fmweb/<site>/releases`. The live version's folder holds
  one; after a publish that failed or was interrupted, an older or unfinished release folder can
  still hold one, or a half-written `portal.env.new`. So treat every release folder as a password
  file: do not copy one and do not share one until you have looked inside it, and see [Publish
  your portal](PUBLISHING.md#where-your-passwords-go) for the steps that find and clean up the
  copies a failed publish leaves. A portal you deploy yourself from the downloaded ZIP has no
  `~/fmweb` folder at all: `START-HERE.md` tells you to put `portal.env` next to the
  `compose.yaml` in the folder you unpack the ZIP into, and that is where it stays.
- **The browser never sees them.** The portal talks to FileMaker from the server, using the
  host's own account. The FileMaker password is sent to FileMaker on the sign-in request only,
  as HTTP Basic over HTTPS (plain HTTP only on localhost, 127.0.0.1 or ::1, or when you set
  `FMWEB_ALLOW_INSECURE_DATA_API=1` for a private network), and every request after that spends
  the session token FileMaker hands back. The staff password is never put in a cookie: the cookie holds a random token
  and nothing else.
- **The extension keeps its own copy apart.** The password of a connection you saved in VS
  Code is kept in VS Code's own storage by default, apart from the project folder and
  apart from the generated bundle.

A host that needs a settings file keeps it outside the folder you copy to other places,
readable only by the account that runs the website. **Publish Your Portal** keeps one for you,
named `portal.env`, in the release folder of the version it is putting online, on your own
server. It belongs there: the `compose.yaml` in that folder reads it, so leave it where the
publisher put it, and do not copy it into another folder by hand.

Only the live version's folder keeps one once a publish has finished and saved its history:
when a newer version goes live, the older folders lose their copy. Until a publish finishes,
and after one that failed or was interrupted, an older or unfinished release folder can still
hold a `portal.env`, or a `portal.env.new` that was never finished - and then more than one
folder on the server holds a secret. Look for those two files in every folder under
`~/fmweb/<site>/releases` before you copy or share one, and follow [Publish your
portal](PUBLISHING.md#where-your-passwords-go) for the clean-up steps. The extension's own Undo
puts the live version's sign-in back for the version it restores, and removes the newer
version's copy when it can save the publishing history.

## What a portal stores

**In FileMaker.** The records visitors submit, with the fields the form maps and nothing
more. A file field puts its upload in the container field of the record, and a signature field
puts a picture of the signature there. The portal has no
Delete action, so a record stays until someone deletes it in FileMaker.

**On the host's disk.** One small file per submission in the intake state directory, by default
`FMWEB_INTAKE_STATE_DIR` or `.fmweb-intake-state` beside `runtime-next` - which is inside the
folder the portal runs from, so set `FMWEB_INTAKE_STATE_DIR` to keep the claims out of it. Each
file holds a fingerprint of what was submitted and, once FileMaker has answered, the receipt of
the record (`fm-...`). It holds no answers, no passwords and no file contents. Keep the
directory outside that folder and the web root, and keep the same path across releases, upgrades
and rollback.

Who can read that directory depends on the operating system. The portal supports Windows
servers as well as Linux and macOS, and only on some of them the portal keeps the directory
private by itself:

- **On a Linux or macOS host** the portal creates the directory with mode `0700` and each
  claim file with mode `0600`, so only the account that runs the website can open them. It
  checks the directory before every submission and refuses to write when another account can
  open it: the submission is answered as an uncertain result and no record is created.
- **On a Windows host** Node cannot set file modes and Windows has none, so the portal sets no
  permissions there and does not check the folder. The directory and the claim files take the
  access rights they inherit from the folder above them. What you must do instead: put the
  state directory where only the account that runs the website (and the administrators) can
  read it, set that with the folder's Windows permissions, and keep the directory out of any
  shared location that other accounts on the host can reach.

**In the server's memory, and gone at every restart.** Staff sessions, customer email addresses,
sign-in codes and sessions, the FileMaker Data API session token, rate-limit and sign-in failure
counters, staged uploads waiting to be attached to a record, and confirmation email counters.
A restart ends all staff and customer sessions, clears pending codes and resets the counters.

**In the visitor's browser.** The `fmweb_staff` cookie expires after 12 hours. The
`fmweb_customer` cookie expires after 8 hours. Each holds only a random 64-character token,
is marked `HttpOnly` so page scripts cannot read it, and is sent only over HTTPS on published
portals. Submitting a public form creates no session.

## What a portal logs and sends

**To FileMaker.** The records the forms map, the uploads for file fields, and the reads a
staff member, customer or public record page asks for; an edit a staff member with edit access
makes; and the one post-submission script the portal names, if you use one. Nothing else
reaches your FileMaker server.

**To its own server, before the visitor moves on.** On a form with more than one page, the
answers the visitor has given so far are sent to the portal's own server to be checked, with
the same rules the final submission uses. The server checks the page the visitor is leaving
and answers with the same messages the visitor would have seen at the end of the form. Nothing
else happens: the check reads no record, writes none, creates no claim, asks nothing of
FileMaker, and writes no answer to the log. The visitor stays on the page until the server
answers, and the page does not change when the answer does not come.

**To your mail relay.** The portal sends customer sign-in codes and any confirmation email the
form defines. Both use the address the visitor typed. For confirmation emails, the saved form
supplies the subject and body, and the visitor's answers fill in the placeholders. The portal
creates no mail account and uses no analytics or telemetry service.

**To its own log.** Short lines on the host's error output, most of them starting with
`fmweb:`, naming what failed, for example the FileMaker error code that came back. They carry no
answers, no passwords and no tokens. The log files themselves are the host's, and they are
yours to keep or delete. Upstream error text from FileMaker is not copied into the log, because
it can contain record data.

**To nobody else.** The running portal opens no connection of its own to any third party.

**But the build you run on the host does.** The `npm ci` and `npm run build` steps the
deployment guide tells you to run on the host do reach other services. `npm ci` downloads the
packages the portal needs from the npm registry, and `npm run build` runs `next build`, which
sends Next.js's own anonymous telemetry - the version, the features the build used and how long
it took - to `telemetry.nextjs.org`. The portal itself sends none of this: the calls come from
the build you run once, on the host, and not from the portal that then serves your visitors.

To turn that telemetry off, set `NEXT_TELEMETRY_DISABLED=1` in the environment of the build
before you run it:

```sh
cd runtime-next
export NEXT_TELEMETRY_DISABLED=1
npm ci --ignore-scripts --include=optional
npm run build
npm start
```

The container recipe in `runtime-next/Dockerfile` already sets that variable, so the packaged
container build sends none. To see the state on a host, run `npx next telemetry status` in
`runtime-next`: it answers whether the telemetry is on. The telemetry is anonymous and carries
nothing about your portal, your visitors or your FileMaker server, but it is still a call to a
third-party service. A host that may reach nothing but your own services needs the variable
set.

## What the staff calendar shows

A published form can opt into a staff month calendar. It is a staff screen, not a public one:
it answers to the same staff sign-in as the list, and an account that may not see the form's
records never reaches it.

**The same read as the list.** The calendar reads the records through the same connection, the
same layout and the same FileMaker account as the staff list. Whatever that account may see is
what the calendar may show, and what it may not see it never holds: the calendar reads no
record the list could not read, and it opens no layout the list does not.

**What reaches the browser.** Only what the calendar needs: the label field's text, the first
day, the last day and the record id of each event, plus how many records were skipped for a
missing, invalid or reversed date and how many fall outside the month. No other field of the record, and
no row of the read, crosses to the browser.

**What it stores.** Nothing of its own. The calendar is built in memory for the request and is
gone when the page is closed; it writes no file, no row and no claim.

**What a staff member can change.** A signed-in staff member with edit access can move an event
one day earlier or later. The server reads the record again first. If its dates are no longer the
ones the calendar shows, the move is refused and nothing is written, so a colleague's change is not
overwritten. Otherwise only the start date and the end date are written, after the form's own rules
for those two fields and with FileMaker's record version check. No other field is sent. It moves the
event; it does not change who may see it.

## Customer sign-in

In the form editor, set the record list or detail page to **Signed-in customers: their own records**
and choose the **Customer email field**. A signed-in customer sees records whose chosen field holds
their verified address and that pass the page's saved filters. Search results and counts follow the
same rules. A customer and staff page can share a form. Each uses its own sign-in.

The portal emails a ten-digit code when the address has a record the customer could see. The
request shows the same confirmation for every valid address, including when it reaches its hourly
limit. The code works once, for that form, for 10 minutes, and stops working after five incorrect
tries. The private preview shows the code on the page. A published portal uses the mail relay on the
host. Download the ZIP and set `FMWEB_MAIL_SMTP_URL` and `FMWEB_MAIL_FROM` to publish these pages.

The portal allows five code requests per address per hour, 30 code requests and 60 verification
requests per minute per server process, and 60 customer record reads per minute per address. A
request counts even when FileMaker or the mail relay fails and no email arrives. A customer session
lasts eight hours or until sign-out. A restart ends all customer sessions.

One busy or hostile visitor can use up the shared request or verification budget and delay
sign-in for everyone. Anyone who knows an address can use up its hourly codes. Set a per-visitor
rate limit at the reverse proxy to curb both kinds of abuse.

Store one email address with no extra spaces in the customer email field. If that field's index
language is Unicode, store the address in lowercase, because FileMaker then treats capital letters
as different and leaves the record out. Anyone who can write to
that field can decide who sees the record. A public form that maps the field lets a visitor file a
record under any address. The portal's FileMaker account can still read every record on the layout
that its FileMaker privileges allow. Use a FileMaker record rule if the account itself should see
fewer records.

## Limits, and what happens to them

| Limit                                                                           | Where it is counted                                                                                                             | What a restart does                                 |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| New submissions per minute per form (`FMWEB_INTAKE_MAX_PER_MINUTE`, default 60) | In memory, per server process, per form. File uploads to the same form share the setting, on a count of their own.              | The count starts again from zero                    |
| Public record reads per minute (`FMWEB_LIST_MAX_PER_MINUTE`, default 120)       | In memory, per server process, shared by the public list and detail pages and their JSON routes                                 | The count starts again from zero                    |
| Staff sign-in guesses                                                           | In memory, one counter for the whole deployment: 10 refusals in 10 minutes and the sign-in answers "wait" until the window ends | The counter is cleared and guessing may start again |
| Confirmation emails per address                                                 | In memory: 3 per address per hour                                                                                               | The counter is cleared                              |
| File size of an upload                                                          | On the server, from the field's own limit (`maxBytes`, 2 MB unless the form says otherwise, 10 MB at most)                      | Nothing to clear                                    |
| Signature                                                                       | On the server: one whole PNG picture that unpacks, of at most 512 KB and 2,000 pixels a side. Anything else is refused.         | Nothing to clear                                    |
| Staged uploads waiting for their record                                         | In memory: at most 50 files, each held for 10 minutes                                                                           | The staged files are dropped                        |
| Customer codes per address                                                      | In memory, per server process. Five per address per hour                                                                        | The counter is cleared                              |
| Customer code requests                                                          | In memory, per server process. 30 per minute across all addresses                                                               | The counter is cleared                              |
| Customer code verification requests                                             | In memory, per server process. 60 per minute across all addresses                                                               | The counter is cleared                              |
| Customer record reads                                                           | In memory, per server process. 60 per minute per address across record pages and their JSON routes                              | The counter is cleared                              |

The check that runs before a visitor moves on to the next page of a form is counted on a
budget of its own, with the same limit and the same setting: a visitor who walks through five
pages does not spend the budget that guards the FileMaker write. The check obeys the limits the
submission obeys as well: it has to come from the portal's own address, it has to be JSON, and
it is no bigger than the 32 KB the submission itself accepts. The browser waits ten seconds for
the answer and keeps the visitor on the page when it does not come.

A limit that is counted in memory is counted **per server process**. Run the portal as the one
process the deployment guide describes: two replicas behind the proxy would each keep their own
count and their own staff and customer sessions. A sign-in on one would be unknown to the other.
Set a per-IP limit at your reverse proxy as well, for the traffic that never reaches the app.

## Duplicate protection, and what a restart does to it

A deployed portal writes a claim to the intake state directory **before** it sends the
create request to FileMaker, and records the receipt when FileMaker answers. The claim file
is private to the account that runs the website on a Linux or macOS host; on Windows it takes
the permissions of the folder it sits in, as described above. So:

- A visitor who presses submit twice, or a browser that retries, does not create a second
  record: the second attempt returns the receipt of the first.
- The same submission id with a different payload is refused as a conflict.
- If FileMaker saved the record but the reply was lost, the portal reports an uncertain
  result rather than guessing. It will not send the create request again, because the record
  may already exist. Look in FileMaker before asking the visitor to submit again.
- A completed receipt can be replayed without creating the record again and without repeating
  its email, its script or its attachments. A replay after a restart does not repeat those
  follow-ups.

The claims live on disk, so they survive a restart and a rollback, and they never expire on
their own. Monitor the size of that directory and keep the claims while a submission id might
still be retried.

## Changing a password

**The portal's FileMaker password.** Change the password in FileMaker first, then set
`FMWEB_DATA_PASSWORD` in the host's environment and restart the app. If you change the
environment first and restart, the next request fails until the new password is in FileMaker
too; the host log names FileMaker code 212 for a wrong account name or password. On a portal
you published with **Publish Your Portal**, publish again and choose **Change the sign-in the
website uses** instead of changing the `portal.env` on the server by hand: the publisher writes
it, and the new version runs on it.

**A staff secret.** Set a new `FMWEB_STAFF_SECRET`, or a new secret for that account inside
`FMWEB_STAFF_ACCOUNTS`, and restart the app. Every session issued under the old secret dies
with it, so anyone signed in with the old password is signed out. On a published portal the
staff area has one account, `staff`, and its password comes with a new sign-in: publish again
with **Change the sign-in the website uses**, and the publish page has a **Copy staff
password** button that puts the new password on your clipboard.

**Removing a staff member.** Take their account out of `FMWEB_STAFF_ACCOUNTS` and restart.
The account can no longer sign in, and the sessions it held die with it. If the person knew the
shared `FMWEB_STAFF_SECRET`, change that too. A published portal has the one account,
`staff`, so publish again with a new sign-in to make the old password stop working.

**The mail relay password.** Set the new `FMWEB_MAIL_PASSWORD` (or `FMWEB_MAIL_USER`) in the
host's environment and restart. Until then the confirmation email cannot be sent, and the
submission itself still succeeds: the email is a note on a saved record, never the reason a
submission fails.

**Signing out one person.** Signing out clears that browser's cookie and revokes the session on
the server. A restart of the app clears every staff session on that host.

## Sign-in by code

A staff member can sign in with a one-time code the portal mails to the address the deployment
gave that account. It is off until you switch it on: set `FMWEB_STAFF_EMAIL_SIGNIN` to `1`
and give every named account its address in `FMWEB_STAFF_EMAILS`. The mail settings
(`FMWEB_MAIL_SMTP_URL` and `FMWEB_MAIL_FROM`) have to be there as well: without them the
code path stays off, because a code that cannot be sent is worse than no code at all. The
password sign-in is untouched and keeps working exactly as before. The code is an alternative
to the password, never a replacement.

Two accounts may not share one address. If `FMWEB_STAFF_EMAILS` gives the same address to two
accounts, the portal refuses to run with that setting and says so: the sign-in can only answer
for one of the two accounts, so the other could never redeem a code and nobody would know
which one it is. The health check (`GET /api/health`) reports the same message, so the
deployment says so at start. Give every account its own address and restart the portal.

This holds as soon as the addresses are filled in, and it holds while the sign-in by code is
off: the setting is read at every start, so a portal with two accounts on one address does not
start, whichever way the sign-in is switched. Take the shared address out of
`FMWEB_STAFF_EMAILS` and restart.

How the code behaves:

- The code is eight random digits from the system's cryptographic source: a hundred million
  of them. It is good for ten minutes and works once; the second try with the same code is
  refused.
- Only a digest of the code is kept, and it is compared in constant time. The code itself is
  never stored.
- A new code for an account cancels the older one, so only the newest code works.
- A wrong code does not take the code field away: the screen keeps the address the person
  typed, the code field and the error, so a mistyped code can be corrected and tried again.
  A new code is one button away ("Send a new code"), and the screen says so when the code
  cannot be used any more. The server's answer is the same for every address, so the screen
  cannot be told; it works this out itself, from the wrong tries it has seen and the time the
  code was asked for.
- The mail has a limit of its own: when it passes, the connection to the relay is closed and
  the code is dropped, so a mail with a code that is no longer valid cannot go out afterwards.
  A relay that took the message before the limit leaves the code good.
- Five wrong tries kill a code. Three code requests per address are allowed in ten minutes,
  and ten wrong guesses for one address are held off for the rest of that window. An account
  has one address, so the request limit is the account's limit too. The hold-off has one scope
  per address, so a flood against one account does not hold off the others, and the code's
  counters are kept apart from the password's: a stranger who only knows a staff address
  cannot use wrong codes or a flood of requests to stop that person signing in with their
  password.
- **Every address is counted the same way.** The counters of this path are keyed by the
  address alone. An address that names a staff account, an address that names none and an
  address whose account was removed are counted in them in exactly the same way, and they get
  the same answers: the same status, the same headers and the same words. Asking for a code
  and entering one are the same for all of them, so a stranger cannot tell which addresses
  belong to an account.
- **The counters are bounded in number and in age.** Each counter holds at most ten thousand
  addresses, and an entry is forgotten when its own window ends - the ten minutes for the
  requests and the hold-off, the day for the guesses - even if that address never comes back.
  A counter that is still running is never forgotten to make room for another one: when a
  counter is full, a request for an address it cannot count is refused rather than left
  uncounted. So a flood of addresses cannot push out the counter of the address it is
  attacking, and cannot buy more guesses for it either. While a counter is full the code path
  refuses the addresses it cannot count; the password sign-in counts in its own counter and
  keeps working, so the staff member can still get in with their password.
- **How many guesses one account can take in a day.** Nothing here counts the caller, so a
  stranger may come from any number of network addresses. The ten-minute hold-off alone would
  let one account receive up to 1,440 wrong guesses in a day (ten every ten minutes). A daily
  limit caps that: **200 wrong guesses per address per day**, counted across every code that
  address is sent. Asking for a new code does not give the guesses back, and the allowance is
  there again the next day.
- The code resolves to the same named account, the same role and the same workspace view the
  password would have given.
- Taking the account out of `FMWEB_STAFF_ACCOUNTS`, or changing its address in
  `FMWEB_STAFF_EMAILS`, retires its unused codes and its open sessions.
- The requests are protected the way the password sign-in is: a request that does not come
  from the portal's own origin is refused.

**What this does not protect against.**

- It is not a second factor. The code stands in for the password, so whoever can read that
  mailbox can sign in to the staff area. Treat the mailbox as a credential.
- It does not make the mail relay safe. The relay sees every code; the code is only as private
  as the relay, its certificate and the mailbox behind it.
- A stranger who knows a staff address can use up that account's daily allowance and stop
  that person from signing in **with a code** for the rest of the day. The password sign-in is
  a separate limit and keeps working, so the staff member can still get in with their
  password.
- The answer to "send me a code" is the same for every address, in wording and in status, and
  it goes out **before** the mail does: the relay is not part of how long the answer takes, so
  a relay that is slow, or one that never answers, shows no difference in the answer. The mail
  is sent afterwards under its own time limit of ten seconds. A send that fails is caught, so
  it cannot take the server down, and it is logged without the address, the code or a token.
  The code that never went out is thrown away, so it cannot be used.
- Codes and staff sessions live in the memory of the server process. A restart clears them,
  and a code issued by one process cannot be redeemed by another: run the portal as the one
  process the deployment guide describes.
- It does not replace HTTPS, the rate limits your reverse proxy sets, or the firewall in
  front of the portal.
- It does not cover the second part of #708: expiring links that share one record. That is a
  separate feature and is not in this release.

## Every setting the host supplies

Each of these names appears in the bundle's `.env.example`. Set them in the environment of
the process that runs the portal, never in a file inside the bundle you copy to other places.
On a server published with **Publish Your Portal**, the publisher writes the FileMaker
account and the staff password for you: it puts `portal.env` in the release folder of the
version it is putting online, before that version goes live, and the `compose.yaml` in that
folder reads it from there. That is where it belongs, so leave it there - do not write a copy
of it by hand, do not copy it into another folder and do not share it. Only the live version's
folder keeps one after a publish that finished and saved its history; after a failed or
interrupted publish an older or unfinished release folder can still hold one, as `Where the
passwords live` explains. One of them, `FMWEB_INTAKE_STATE_DIR`, names a folder on the host
rather than a value; who can read that folder depends on the operating system, as `What a
portal stores` explains.

| Name                            | What it is                                                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `FMWEB_DATA_API_URL`            | The Data API root, e.g. `https://fm.example.com/fmi/data/vLatest`                                                                                                        |
| `FMWEB_DATA_DATABASE`           | The database that holds the form's layout                                                                                                                                |
| `FMWEB_DATA_USERNAME`           | A dedicated, least-privilege account for this portal                                                                                                                     |
| `FMWEB_DATA_PASSWORD`           | Its password                                                                                                                                                             |
| `FMWEB_INTAKE_STATE_DIR`        | Absolute writable state directory on persistent local storage. Keep the same path on upgrades and rollback. Defaults to `.fmweb-intake-state` beside `runtime-next`.     |
| `FMWEB_ALLOW_INSECURE_DATA_API` | Set to `1` only for a private network that needs plain HTTP. Plain HTTP is refused except on localhost, 127.0.0.1 or ::1, or when this setting is explicitly set to `1`. |
| `FMWEB_INTAKE_MAX_PER_MINUTE`   | New submissions allowed per minute per form, and file uploads to that form share the setting. The default is 60.                                                         |
| `FMWEB_LIST_MAX_PER_MINUTE`     | Public record reads allowed per minute per server process. The default is 120.                                                                                           |
| `FMWEB_STAFF_SECRET`            | The staff sign-in password for `/staff/<form>`                                                                                                                           |
| `FMWEB_STAFF_ACCOUNTS`          | Named staff accounts with roles: `alice=<secret>:edit,bob=<secret>:view`. A name or a secret may not be given twice.                                                     |
| `FMWEB_STAFF_EMAILS`            | The address each named account signs in with: `alice=alice@example.com,bob=bob@example.com`. The address belongs to the account, so a request may only pick the account. |
| `FMWEB_STAFF_EMAIL_SIGNIN`      | Set to `1` to offer sign-in by a one-time code. It stays off unless the mail settings are there as well.                                                                 |
| `FMWEB_WORKSPACES_FILE`         | Optional path to the workspace manifest. Defaults to `workspaces.json` beside `portal.meta.json`.                                                                        |
| `FMWEB_INTAKE_EMBEDDINGS_FILE`  | Optional path to the public intake embedding manifest. Defaults to `intake-embeddings.json` beside `portal.meta.json`.                                                   |
| `FMWEB_MAIL_SMTP_URL`           | Your own mail relay (`smtp://host:587` or `smtps://host:465`) for confirmations and customer sign-in codes.                                                              |
| `FMWEB_MAIL_USER`               | The relay account, when the relay needs one                                                                                                                              |
| `FMWEB_MAIL_PASSWORD`           | Its password                                                                                                                                                             |
| `FMWEB_MAIL_FROM`               | The sender address for confirmations and sign-in codes                                                                                                                   |
| `FMWEB_MAIL_CA`                 | The PEM text of the relay's certificate authority, for a relay on a private one. It replaces the list Node trusts, so include any other authority the chain needs.       |

## What this page does not promise

This page describes what the current code does. It is not a promise about a FileMaker Server's
own security, about your host, or about the reverse proxy in front of the portal. Those are
yours to configure: serve the portal over HTTPS, keep the staff area on a path you do not
publish, and give the FileMaker account only the privilege set the portal needs. It is also not
a promise that the host stays inside your own network while you build: the build step reaches
the npm registry, and Next.js's own telemetry server unless you turn it off. Those are the only
outward calls the bundle's build makes, and `What a portal logs and sends` says how to turn the
telemetry off.
