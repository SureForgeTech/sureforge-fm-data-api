# Moving from Claris Studio

Claris will shut down Claris Studio on **March 15, 2027**. After that date the links stop working and Claris deletes the data stored in Studio. Your FileMaker data is not affected. [Read Claris's notice](https://support.claris.com/s/answerview?anum=000049208&language=en_US) (read December 23, 2026).

FileMaker Data API Tools builds web forms, public record pages and a staff area that save straight to **your own FileMaker file**. You run the website on your own server, so it does not depend on us staying in business.

It is not a copy of Claris Studio. This page says what you can rebuild, what you cannot, and the order to do it in.

## What you can rebuild

| In Claris Studio                   | Here                                                                                                                                                                                                  |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Form, open to anyone with the link | A web form, in one step or several, with questions that appear only when they are needed, and file uploads. You can embed it in your website. A confirmation email needs the ZIP on your own hosting. |
| List, or list with details         | A list and record page with search, with public, staff or customer access                                                                                                                             |
| Spreadsheet                        | A staff list and grid where staff sort, filter and edit records, with CSV download                                                                                                                    |
| Kanban                             | A staff board grouped by a field you choose, such as Status                                                                                                                                           |
| Dashboard                          | A staff page with a count, a total and one bar chart                                                                                                                                                  |
| Timeline                           | A read-only staff timeline with a start and end date                                                                                                                                                  |
| Calendar                           | A staff month calendar with a start date and an optional end date. Staff can move an event a day earlier or later                                                                                     |
| Hub                                | A staff workspace that groups pages for the accounts you name. On **My server** that is the one account, `staff`.                                                                                     |
| Team members who can view or edit  | Staff accounts, each set to view only or view and edit. Publishing to **My server** sets up one; more need the ZIP on your own hosting.                                                               |
| Starter views                      | Thirteen templates, including events, membership, support, a project tracker and a directory                                                                                                            |
| Each customer’s own records        | Customers sign in with a code emailed to the address on their records. Use the ZIP and set up email on your host.                                                                                     |

## What you cannot do here yet

- Show a picture gallery.
- Sign staff in with your company's single sign-on.
- Drag bars on a timeline to change dates.
- Collect signatures, ratings or rankings.
- Sign in to FileMaker Cloud with a Claris ID.

If one of these is what your team depends on, plan for it first.

## Move in five steps

### 1. List what you have

Write down each Studio form and view, who uses it, and where its link appears. Claris says links cannot be redirected, so every printed QR code, email signature and web page needs the new address.

### 2. Get your data out

Export each Studio table as CSV. Claris says the export is available at any time until the shutdown. Download attached files too, and check that they open. A CSV file does not hold the files themselves.

### 3. Give the data a home in FileMaker

Import the CSV files into tables in your FileMaker file. Make a layout for the website with only the fields the website needs.

If a view already used your FileMaker data, the data is already there.

### 4. Build the replacement

1. Install [FileMaker Data API Tools](https://marketplace.visualstudio.com/items?itemName=SureForgeTech.filemaker-data-api-tools).
2. Enter your server address, account and password, and pick your file.
3. Choose a template, pick your layout and check the suggested fields.
4. Preview the form and send a test record.

### 5. Publish, then switch the links

[Publish your portal](./PUBLISHING.md) to a server you control. Run both versions side by side for a week or two. Then change the links and turn off the Studio form so no answers land in the old place.

Leave time before March 15, 2027 to export once more and compare the record counts.

## What it costs

The extension is free and open source. You pay for:

- a Linux server with 2 GB of memory, from the hosting company you choose;
- a web address;
- your FileMaker license, as today. FileMaker counts data sent through the Data API against a yearly allowance, so check yours if the website is busy.

## Want someone to do it with you?

[ABD Enterprises](https://abdenterprises.com), the company behind this extension, helps teams leave Claris Studio. A $500 consultation gives you a written proposal with scope, plan, timeline and cost. Development is $125 per hour after you agree on the scope. [Contact Alan](https://abdenterprises.com/index.html#contact).

This extension is independent and is not affiliated with or endorsed by Claris.
