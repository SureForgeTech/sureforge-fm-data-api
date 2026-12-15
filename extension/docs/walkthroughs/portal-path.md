# The path to a web portal

Decide which records visitors can see and which fields they can submit. Prepare a FileMaker layout and an account with only the access the portal needs.

In **FileMaker: Start Here**, use **Connect and Test → Add Connection Profile** to connect. Under **Build a Web App**, open **Build a Portal**, choose a starter and select **Create or resume the app**. Preview with sample data, then choose **Save to FileMaker** and submit one record to a test file.

When the form is ready, choose **Prepare for publishing** in **Build a Portal**. With Marketplace 1.12.1, use `.fmweb/deploy/DEPLOY.md`. In 1.13.0, approve the exact FileMaker mappings for all bundled forms and follow `DEPLOY.md` in the active bundle reported by the wizard. Copy that whole bundle to your host, build and restart the app, then compare `/api/health` with the version in the copied `portal.meta.json`.

[Open the Web Portal Guide](command:filemakerDataApiTools.openWebPortalPath) for the full steps.
