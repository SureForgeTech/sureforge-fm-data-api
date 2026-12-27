# Create an FM Web app

The quickest way is **FileMaker: Choose a Template**. It shows all fourteen templates as pictures. Pick one, choose your layout, check the suggested fields and select **Create my form**, or try it with sample data. The steps below use lists instead of pictures. For **Customer Portal**, use **Choose a Template** with your own fields: picking fields from a list makes only the request form, without customer sign-in or record pages.

In **FileMaker: Start Here**, choose **Build a Web App → Create FM Web App**. You can also run **FileMaker: Create FM Web App** or use the new-file button above Connections. If no folder is open yet, the wizard offers to open one and picks up where it left off afterwards.

Choose a starter: **Event Registration**, **Feedback or Request Form**, **Service Inquiry**, **Appointment Request**, **Application**, **Contact Form**, **Support Ticket**, **Membership Sign-up**, **Suggestion Box**, **RSVP**, **Project Tracker**, **Directory**, **Customer Portal** or **Signed Form**. The starter names the saved app, so choosing the same starter again reopens it instead of starting over.

Choose **Try sample fields** to start with invented data and no connection, or **Use FileMaker fields** from a saved connection and layout. Select the fields, then edit the title, branding, labels, required rules and choices in the form editor. Use Move up and Move down to arrange fields.

Choose **Draft form from a prompt** to describe the fields you want. Pick a FileMaker layout, review the suggested mappings, and adjust the draft in the form editor. Suggestions use field metadata and the extension matches them on your computer.

Choose **Save app** to keep your edits in the workspace, **Save and preview sample** for an invented-data sample, or **Save to FileMaker** to accept real submissions. The latter saves the app and names the connection, database and layout in a native confirmation. Choose **Enable FileMaker saves**, then submit the private browser form to create a real test record. Credentials stay in the extension. Return to **Create FM Web App** to continue editing the saved app.

A repeated submission identifier reuses its original receipt after success. An uncertain write is never retried automatically, even after restarting the preview; check FileMaker before starting a new submission.

Use **Choose FileMaker fields** to replace sample fields. In 1.13.0, review the changes and choose **Open draft**. Record pages, related rows, confirmation email and the after-submit script start turned off. Review the draft before saving.

In 1.13.0, use **Advanced tools → Save and export app** to save and generate a local scaffold. Marketplace 1.12.1 labels this action **Export app**. For deployment, choose **Build a Portal → Prepare for publishing** and follow `DEPLOY.md`.
