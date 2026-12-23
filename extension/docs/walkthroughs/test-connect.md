# Connect

![The FileMaker sidebar after connecting: a layout, its fields and the Layout Inspector](../marketplace/explorer.png)

**Connect** on the **Connect to FileMaker** screen opens a session right away. If
you used **Save Profile** instead, choose **Connect Now** in the notification. To
connect later, right-click a saved
profile in **Connections** and choose **Connect**, use **Connect** in the
**Layout Inspector** welcome view, or run **FileMaker: Connect** from the
Command Palette (`Ctrl/Cmd+Shift+P`). If you have no profiles, choose
**Add Connection Profile** in the **Connections** welcome view.

What you'll see:

1. A toast confirming the connection (e.g. _Connected to Production_).
2. A persistent **status-bar item** that tells you which profile is active
   between reloads.
3. The sidebar populates with the database's **layouts**, **fields**,
   **value lists**, **saved queries**, and **schema snapshots**.

Under the hood the extension is:

- **Authenticating** — opens a session against the Data API and stores the
  token in your OS keychain.
- **Refreshing proactively** — renews the token before its nominal
  15-minute expiry, so long-running queries don't get kicked out.
- **Retrying transient failures** — network blips, 5xx errors, and
  timeouts are retried with exponential backoff so you don't have to.

> **If Connect fails**, the error toast offers **Retry**, **Edit Profile**,
> and **Details…**. The Details document is redacted but includes the
> retry chain and the failing endpoint — useful for filing bug reports.

To check a connection without signing in, right-click a profile and choose **Diagnose Connection**, or run **FileMaker: Diagnose Connection** from the Command Palette. To end a session, right-click the connected profile and choose **Disconnect**. Once connected, **FileMaker: Test My Server** can run a separate read-only check; its optional scratch-record and script tests ask separately.
