# Publish your portal

**FileMaker: Publish Your Portal** puts a saved portal online. Open it from **FileMaker: Start Here → Build a Web App**, or select **Publish…** in the form editor.

There are three ways:

- **My server.** We send the website to a Linux server you can sign in to, start it with HTTPS and check that it works.
- **New server on DigitalOcean.** No server yet? We create one in your DigitalOcean account after showing you its price. Then you publish to it like any other server.
- **Download a ZIP.** You get everything needed to run it, with instructions, for your IT team or hosting company. The ZIP holds no passwords.

## Before you start

Your portal must be saved with FileMaker fields, not sample fields.

You need:

- **A Linux server** with 2 GB of memory and at least 3 GB of free disk space. A server runs one portal. Amazon EC2 and Lightsail, Azure virtual machines and DigitalOcean Droplets all work this way. The hosting company charges you for it.
- **Docker 28 or later with Docker Compose** on that server.
- **Ports 80 and 443 open to everyone.** Amazon calls this a security group. Azure calls it a network security group.
- **A web address** that points to the server, such as `portal.example.com`.
- **A FileMaker Server the web server can reach over HTTPS**, with a certificate from a public authority. FileMaker's built-in certificate does not work here.
- **A FileMaker account made only for the website**, with the `fmrest` extended privilege and access to only what the forms need.

## Let us create a server on DigitalOcean

We have tested this with a stand-in for DigitalOcean, not yet with a live account.

1. Create a DigitalOcean account and add a way to pay. The server is yours, and DigitalOcean bills you directly.
2. In DigitalOcean, open **API**, then **Tokens**, and make a token that expires soon. Choose custom scopes: `droplet` create and read, `ssh_key` create and read, and read for `actions`, `image`, `regions`, `sizes`, `snapshot` and `vpc`.
3. Run **FileMaker: Publish Your Portal** and select **New server on DigitalOcean**. Enter the token and your web address, then select **Show prices**.
4. Choose a server and a location, then select **Create server…**. A window shows the monthly price. Nothing is ordered until you agree to it there.
5. When the server is ready, the page shows its address. Add an **A** record for your web address that points to it.
6. Wait about two minutes for the server to finish setting up, then select **Publish**.

What to know:

- DigitalOcean charges you until you delete the server in its control panel. Turning it off does not stop the charge. This extension never deletes a server.
- If an order does not finish, for example because VS Code was closed, the publish page tells you to check your DigitalOcean account the next time you open it.
- The token is used for these requests only and is never saved. You can delete it afterward.
- An SSH key is made on your computer the first time, used for every server you create this way, and kept in VS Code's own storage folder for this extension. Only its public half goes to DigitalOcean. The key has no passphrase, so anyone who can use your computer account can use it.
- The server runs Ubuntu 24.04 with Docker from Docker's own package source.

## Set up a server yourself

### 1. Create the server

Choose Ubuntu 24.04 LTS and at least 2 GB of memory. When the hosting company asks how you want to sign in, choose **SSH key**, not password. Save the key file it gives you.

If you already have a key, you can add its public half instead. To make a new one on macOS, Windows or Linux:

```sh
ssh-keygen -t ed25519
```

If your server only accepts a password today, add your key to it once, then use the key:

```sh
ssh-copy-id ubuntu@203.0.113.10
```

Windows has no `ssh-copy-id`. Copy the text of your `.pub` file and add it as a new line in `~/.ssh/authorized_keys` on the server.

### 2. Install Docker

Sign in to the server and follow [Docker's steps for Ubuntu](https://docs.docker.com/engine/install/ubuntu/). Then let your account use Docker:

```sh
sudo usermod -aG docker "$USER"
```

An account that can use Docker can control the whole server, so use a server that only runs your portal.

### 3. Point your web address at it

Where you manage your domain, add an **A** record for the address you want, such as `portal`, with the server's IP address. It can take a few minutes to work.

## Publish to your server

1. Run **FileMaker: Publish Your Portal** and keep **My server** selected.
2. Enter the web address, the server address, your sign-in name and the key file. Common sign-in names are `ubuntu`, `ec2-user`, `azureuser` and `root`.
3. Enter the FileMaker account the website uses. If it is the account from your connection, you can leave the password empty.
4. Select **Publish**. Choose the forms, review the FileMaker layouts and fields, and approve them.
5. The first time, VS Code shows the server's identity and asks if it is your server. Compare it with the one in your hosting company's console if you can.

The page then shows each step. The first publish takes a few minutes because the server builds the website. At the end we open the form page the way a visitor would and show you the links.

Select **Copy staff password** to sign in to the staff area. The sign-in name is `staff`.

## Publish again, or go back

- **Publish again** sends a new version. The website keeps its FileMaker sign-in and staff password unless you select **Change the sign-in the website uses**.
- If you change the connection to another FileMaker file, the page says so and sends the new sign-in with the next publish.
- Each time you send a new sign-in, the staff area gets a new password too. Do this when someone who knows the staff password leaves. Then select **Copy staff password** and share it with the others.
- If two people publish to the same server at the same moment, only one goes online. The other stops with a message and leaves that website alone.
- If the server already runs a website from another project or computer, you are asked before it is replaced. If that website was published with another sign-in name, publishing stops, because it could not be started again from here if something failed.
- If a publish is interrupted before **Starting the website**, the live website keeps its version and its sign-in. If the connection drops after that, either version may be online. Open the website and check that the form loads and that you can sign in to the staff area. Then publish again: the page asks for the sign-in again, which puts it right.
- If the new version does not start or fails its check, the previous version is started again.
- If it is not certain which version is online, **Copy staff password** asks which password you want. If none of them works, publish again with **Change the sign-in the website uses**.
- **Undo last publish** returns to the version before. The server keeps the last five.

Undo keeps the newest FileMaker sign-in. If you switched the website to another FileMaker file, check that the earlier forms fit it before you undo.

FileMaker records are never changed by publishing or undoing.

## Where your passwords go

- Your SSH key stays on your computer. The extension uses your computer's own `ssh` program and never reads the key.
- The FileMaker password and the staff password are sent once over that connection. They are saved in one private file, `portal.env`, in the live version's folder under `~/fmweb/<site>/releases` on the server, readable only by your account there. They are not in the ZIP or your project folder. If a publish fails, its copy is normally removed. A copy can stay if the connection is lost, or if the server can neither stop the new version nor go back to the previous one. After such a failure, or when you change a password, sign in to the server with the name you published with and look for `portal.env` and `portal.env.new` in the folders under `~/fmweb/<site>/releases`. Publish once more first, so the server knows for certain which version is live. Then only that version needs `portal.env`, and you can delete the others. Before that, the server may still need an older copy to go back.
- The staff password is also kept in VS Code's secret storage, so you can copy it later.

## If something goes wrong

Each message says what to fix. These are the common ones:

| Message                                                           | What to do                                                                                                                                               |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The server did not accept your key                                | Choose the key file you got when you created the server, and check the sign-in name. If the key has a passphrase, run `ssh-add` with the key file first. |
| The web address does not point anywhere yet                       | Add the A record, wait a few minutes and publish again.                                                                                                  |
| The website has no valid HTTPS certificate yet                    | Check that the address points to this server and that ports 80 and 443 are open to everyone. Then publish again.                                         |
| Another web server already uses port 80 or 443                    | Use a server without one, or download the ZIP and follow `DEPLOY.md`.                                                                                    |
| The web server cannot reach your FileMaker Server                 | FileMaker Server must accept HTTPS from the web server. One that is only on your office network needs a firewall rule or a private connection.           |
| The web server does not trust your FileMaker Server's certificate | Install a certificate from a public authority on FileMaker Server.                                                                                       |

## What we have tested

An automated check publishes to a throwaway Linux server on the same computer, with a stand-in for FileMaker Server. It covers signing in, a wrong password, publishing, a submitted form, publishing again, returning to the previous version, undo and the ZIP. Publishing to Amazon, Azure and DigitalOcean servers has not been tested yet. Creating a DigitalOcean server was tested with a stand-in for DigitalOcean's service, and its setup steps on a clean Ubuntu 24.04.

## Not covered

- Web hosting that only accepts files, such as plain FTP hosting. A portal is a running program, so it needs a server.
- Windows servers. Use the ZIP and follow `DEPLOY.md`.
- Confirmation emails. The extension does not send your mail server's settings, so a published form saves the record but sends no email. Use the ZIP and add the `FMWEB_MAIL_` settings from `DEPLOY.md`.
- Customer pages. A record page or access rule for signed-in customers mails a one-time sign-in code, and the extension does not send your mail server's settings, so **Publish Your Portal** refuses to publish a portal with customer pages for now. Use the ZIP and set `FMWEB_MAIL_SMTP_URL` and `FMWEB_MAIL_FROM` on the host, the way `DEPLOY.md` says.
- Staff sign-in by code. The code is sent by mail, and the extension does not send your mail server's settings, so a portal published this way has no mail settings: the staff page does not offer the code, and a request for one is refused with 403. Use the ZIP and set `FMWEB_MAIL_SMTP_URL` and `FMWEB_MAIL_FROM` on the host, with `FMWEB_STAFF_EMAIL_SIGNIN` and `FMWEB_STAFF_EMAILS`, the way `DEPLOY.md` says.
- Several staff accounts. A published website has one account, named `staff`. A workspace opens for it only if you list `staff` in `.fmweb/workspaces.json`.
- Connections through a proxy. The website needs to sign in to FileMaker Server directly.
