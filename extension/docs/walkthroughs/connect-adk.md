# Connect from your Claris ADK project

Open the folder containing `adk.json` in VS Code. Run **FileMaker: Connect to the FileMaker File in This ADK Project** to choose a hosted file. If a saved connection points to the same file, choosing it connects right away with that connection's account, so pick it only if it already uses the limited portal account. Otherwise choose **Add a New Connection**, check the server and database in the wizard, then enter a separate portal account and its password. The wizard leaves the account name empty. A local file needs to be hosted on FileMaker Server before you can reach it through the Data API.

ADK connects to hosted files over port 5003 with a [Full Access] account. It needs FileMaker Server 26.1.1 or later with **Allow ADK Connections** turned on in **Admin Console → Configuration → General Settings** (off by default). Version 26.1.1 also needs a manual `ClarisConfig.json` step; 26.1.2 and later do not. The extension and published portals use the FileMaker Data API over HTTPS, normally port 443, with a separate limited account whose privilege set has `fmrest` and only the access the portal needs. Never give the portal the ADK's account.

Run **FileMaker: Add Web Portal Guidance for AI Agents** to add the portal steps to the project's `AGENTS.md`.

These steps follow [Claris's ADK help](https://help.claris.com/en/agentic-development-kit-help/content/index.html). Claris describes ADK as pre-release software. Reading ADK projects and adding guidance to their `AGENTS.md` were tried with ADK 0.18.0 and FileMaker Pro 26.1.2 on 2026-12-07; running the commands in VS Code was not. [Open the Web Portal Guide](command:filemakerDataApiTools.openWebPortalPath) and look for the Claris ADK section.
