# FileMaker Cloud sign-in validation

The internal Claris ID adapter in the extension supports a read-only smoke test. It is off by default and has no VS Code command, wizard step, or workspace setting. Existing profiles still use their saved sign-in method.

1. Use an authorized Claris ID account on a FileMaker Cloud demo tenant. Grant the account access to the demo database with the FileMaker Data API privilege and enough rights to list layouts and read a synthetic record.
2. Obtain a fresh Claris ID **ID token** using the [Claris Customer Console instructions](https://help.claris.com/en/customer-console-help/content/create-fmid-token.html). That flow uses Amazon Cognito and supports MFA. The adapter accepts the ID token from a trusted extension-host caller and does not collect the Claris ID password or manage refresh tokens.
3. In an extension-host smoke harness, explicitly enable the adapter with the exact approved direct FileMaker Cloud HTTPS profile. The adapter accepts Claris-hosted `*.filemaker-cloud.com` addresses and the standard Data API path. Use the approved guard and leak scan for any live trial.
4. Sign in, list layouts, read a known synthetic record, and sign out. Verify that an expired session requires a fresh sign-in. If FileMaker does not confirm sign-out, record that step as failed even though the adapter clears local access. Record sanitized pass or fail on #807 with the tested revision and environment.

The [Claris Data API login guide](https://help.claris.com/en/data-api-guide/content/log-in-database-session-claris-id.html) specifies `Authorization: FMID` for session creation and returns the FileMaker session token in `X-FM-Data-Access-Token`. The adapter keeps the session token in memory through the extension's secret-store interface and uses it as a bearer token for reads and logout. It sends the Claris ID token only for the initial exchange. The adapter instance is scoped to one profile and host.

Run the mock smoke with `npm test -w extension -- test/unit/clarisIdAdapter.test.ts`. A passing mock smoke establishes the exchange and session lifecycle in the extension. Live tenant compatibility requires a separate guarded run.
