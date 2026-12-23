# Add a connection profile

![The connection wizard filled in with example values](../marketplace/connection-setup.png)

A **connection profile** stores how to reach your FileMaker server and which
database to talk to. Passwords are stored in your OS keychain via VS Code's
SecretStorage — they never sit on disk in plain text.

Use Claris FileMaker Server with the Data API enabled. FileMaker Cloud sign-in with a Claris ID is not supported yet.

Click the **Add Profile** button or run **FileMaker: Add Connection Profile**
from the Command Palette (`Ctrl/Cmd+Shift+P`). Then:

1. Enter your **server address** (for example `https://fm.example.com`), your
   **username** and your **password**.
2. Select **Find my files** and pick your file. If the server does not show its
   files, type the file name without `.fmp12`.
3. Select **Connect**. The extension tests the sign-in, saves the connection and
   opens it. If the test fails, nothing is saved and you see what to fix.

Proxy connections and custom API paths are under **Advanced server options**.
Leave them alone unless your administrator says otherwise.

> **Tip:** Connection profiles are global to your VS Code install — they
> follow you between workspaces. **Saved queries**, on the other hand, are
> workspace-scoped by default; change `filemaker.savedQueries.scope` to
> `global` if you want them to follow you too.
