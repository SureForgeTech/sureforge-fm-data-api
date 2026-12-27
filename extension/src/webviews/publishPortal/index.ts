import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';

import { versionFooterHtml } from '../../about/runtimeVersion';
import type { Logger } from '../../services/logger';
import {
  hostedPackage,
  portalEnv,
  webAddress,
  zipFiles,
  type PackageFiles
} from '../../services/portalPackage';
import {
  CONSOLE,
  DigitalOcean,
  OrderUnclear,
  type DigitalOceanOptions,
  type ServerPlan
} from '../../services/digitalOcean';
import {
  NEEDS_HTTPS,
  OnlineError,
  PortalPublisher,
  PublishError,
  serverTarget,
  type PublisherOptions,
  type PublishRequest,
  type ServerTarget
} from '../../services/portalPublisher';
import { buildWebviewCsp, createNonce } from '../common/csp';
import { getStringField, toRecord } from '../common/messageValidation';

/** A prepared release, read back and verified from the project folder. */
export interface PreparedRelease {
  version: string;
  files: PackageFiles;
  forms: Array<{ id: string; title: string }>;
}

/** What the portal uses that publishing from here does not set up, in words for the user. */
function notPublished(files: PackageFiles): string[] {
  const read = (file: string): Record<string, unknown> => {
    try {
      return toRecord(JSON.parse(files.get(file)?.toString('utf8') ?? '')) ?? {};
    } catch {
      return {};
    }
  };
  const forms = [...files.keys()].filter((file) => file.endsWith('.intake.json')).map(read);
  if (
    forms.some((form) => {
      const views = toRecord(form.views);
      return (
        toRecord(views?.list)?.access === 'customer' ||
        toRecord(views?.detail)?.access === 'customer'
      );
    })
  ) {
    throw new PublishError(
      'My server cannot send customer sign-in emails yet. Use the ZIP and set FMWEB_MAIL_SMTP_URL and FMWEB_MAIL_FROM on the host.'
    );
  }
  const problems: string[] = [];
  const mail = forms
    .filter((form) => form.confirmation)
    .map((form) => getStringField(form, 'title') ?? '');
  if (mail.length) {
    problems.push(
      `Confirmation emails are not sent, because the server does not get your mail settings: ${mail.join(', ')}. Records are still saved.`
    );
  }
  const { workspaces } = read('workspaces.json');
  const closed = (Array.isArray(workspaces) ? workspaces : [])
    .map((item) => toRecord(item) ?? {})
    .filter(({ accounts }) => !Array.isArray(accounts) || !accounts.includes('staff'))
    .map((item) => getStringField(item, 'title') ?? getStringField(item, 'id') ?? '');
  if (closed.length) {
    problems.push(
      `Nobody can open these staff workspaces, because the server has one account, named staff, and it is not listed in them: ${closed.join(', ')}. Add staff to them in .fmweb/workspaces.json.`
    );
  }
  return problems;
}

export interface PublishPortalDeps {
  /** The project folder; with the site it names what is remembered between visits. */
  root: string;
  /** The publishing environment, or `default`. */
  site: string;
  siteLabel?: string;
  /** The FileMaker connection the website uses. */
  connection?: {
    name: string;
    server: string;
    dataApiUrl: string;
    database: string;
    username: string;
    password: () => Promise<string | undefined>;
  };
  /** Runs Prepare for publishing. Undefined when the user cancels it. */
  prepare: () => Promise<PreparedRelease | undefined>;
  isOffline: () => boolean;
  logger: Pick<Logger, 'warn'>;
  createPublisher?: (
    options: PublisherOptions
  ) => Pick<PortalPublisher, 'inspect' | 'publish' | 'undo'>;
  createCloud?: (
    options: DigitalOceanOptions
  ) => Pick<DigitalOcean, 'plans' | 'key' | 'create' | 'address'>;
}

/** What is kept between visits, on this computer only. It never holds a password. */
interface RememberedSite {
  host: string;
  port: number;
  user: string;
  keyPath?: string;
  address: string;
  username?: string;
  /** Where the website last went online. What was typed since then does not change it. */
  live?: ServerTarget & {
    address: string;
    version: string;
    url: string;
    /** The FileMaker file the website signs in to, so a changed connection is noticed. */
    source: string;
  };
}

const HELP_URL =
  'https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/PUBLISHING.md';

/** Kept for the computer, not for one project. */
const OPEN_ORDERS = 'fmweb.cloudOrders';

interface OpenOrder {
  key: string;
  address: string;
  id?: number;
}

const serverName = ({ user, host, port }: ServerTarget) => `${user}@${host}:${port}`;

/** One page with the ways to put a portal online. */
export class PublishPortalPanel {
  private static current: PublishPortalPanel | undefined;

  /** Sites with a publish or undo under way, which outlives its page while it stops cleanly. */
  private static readonly working = new Set<string>();

  private busy?: AbortController;
  private disposed = false;
  /** A release that was prepared but did not go online, so trying again asks nothing twice. */
  private waiting?: PreparedRelease;
  /** What DigitalOcean offered, so the price the user agrees to is the one it listed. */
  private plans: ServerPlan[] = [];

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly context: vscode.ExtensionContext,
    private deps: PublishPortalDeps
  ) {
    panel.webview.html = renderPublishPortal(panel.webview, context);
    panel.onDidDispose(() => {
      this.disposed = true;
      this.busy?.abort();
      if (PublishPortalPanel.current === this) PublishPortalPanel.current = undefined;
    });
    panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.receive(message);
    });
  }

  public static show(context: vscode.ExtensionContext, deps: PublishPortalDeps): void {
    const current = PublishPortalPanel.current;
    if (current) {
      // A publish that is under way keeps its page and its site.
      if (current.busy || current.key('') === siteKey(deps, '')) {
        if (!current.busy) current.refresh(deps);
        current.panel.reveal(vscode.ViewColumn.One);
        return;
      }
      current.panel.dispose();
    }
    const panel = vscode.window.createWebviewPanel(
      'filemakerPublishPortal',
      'Publish Your Portal',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(context.extensionUri, 'dist', 'webviews', 'publishPortal', 'ui')
        ]
      }
    );
    PublishPortalPanel.current = new PublishPortalPanel(panel, context, deps);
  }

  /** The connection may have changed while the page was open. */
  private refresh(deps: PublishPortalDeps): void {
    const seen = ({ connection }: PublishPortalDeps) =>
      connection &&
      JSON.stringify([
        connection.name,
        sourceOf(connection),
        connection.server,
        connection.username
      ]);
    const changed = seen(this.deps) !== seen(deps);
    this.deps = deps;
    if (!changed) return;
    // What was prepared belongs to the earlier connection.
    this.waiting = undefined;
    // Filling the page in again replaces what was typed, so it happens only for a change.
    void this.receive({ type: 'ready' });
  }

  private key(kind: string): string {
    return siteKey(this.deps, kind);
  }

  private get remembered(): RememberedSite | undefined {
    return this.context.globalState.get<RememberedSite>(this.key('publishedSite'));
  }

  private async receive(raw: unknown): Promise<void> {
    const message = toRecord(raw);
    const type = message ? getStringField(message, 'type') : undefined;
    if (!message || !type) return;
    try {
      switch (type) {
        case 'ready':
          await this.sendInit();
          break;
        case 'pickKey':
          await this.pickKey();
          break;
        case 'cancel':
          this.busy?.abort();
          break;
        case 'zip':
          await this.work((signal) => this.downloadZip(message, signal));
          break;
        case 'publish':
          await this.work((signal) => this.publish(message, signal));
          break;
        case 'cloudPlans':
          await this.work((signal) => this.cloudPlans(message, signal));
          break;
        case 'cloudCreate':
          await this.work((signal) => this.cloudCreate(message, signal));
          break;
        case 'orderSeen':
          // Only what this page showed was checked: another window can have ordered since.
          if (!this.busy) {
            await this.context.globalState.update(
              OPEN_ORDERS,
              this.openOrders.filter(({ key }) => !this.shownOrders.includes(key))
            );
          }
          await this.sendOrders();
          break;
        case 'undo':
          await this.work((signal) => this.undo(signal));
          break;
        case 'openSite': {
          const url = this.remembered?.live?.url;
          if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
          break;
        }
        case 'copyStaff': {
          const password = await this.staffPassword();
          if (password === undefined) break;
          if (password) await vscode.env.clipboard.writeText(password);
          await this.post({
            type: 'notice',
            message: password
              ? 'The staff password is on your clipboard.'
              : 'This computer does not have the staff password. Publish again and choose to change the sign-in.'
          });
          break;
        }
        case 'help':
          await vscode.env.openExternal(vscode.Uri.parse(HELP_URL));
          break;
        default:
          break;
      }
    } catch (error) {
      this.deps.logger.warn('Publish page request failed.', { type, error });
      await this.post({ type: 'failed', message: messageOf(error) });
    }
  }

  private async sendInit(): Promise<void> {
    const { connection, siteLabel } = this.deps;
    const saved = this.remembered;
    await this.post({
      type: 'init',
      siteLabel,
      connection: connection && {
        name: connection.name,
        server: connection.server,
        database: connection.database,
        username: connection.username
      },
      saved,
      // The server keeps the sign-in it was given, so another file needs a new one.
      connectionChanged: Boolean(
        saved?.live && connection && saved.live.source !== sourceOf(connection)
      ),
      hasStaffPassword: await this.hasStaffPassword(),
      maybeOnline: await this.maybeOnline()
    });
    await this.sendOrders();
  }

  /** New passwords of publishes with an uncertain end, by server: any of them may be the right one. */
  private async unsurePasswords(): Promise<Record<string, string[]>> {
    const text = await this.context.secrets.get(this.key('staffPasswordsUnsure'));
    return text ? (JSON.parse(text) as Record<string, string[]>) : {};
  }

  private async addUnsurePassword(server: string, password: string): Promise<void> {
    const all = await this.unsurePasswords();
    await this.keepUnsurePasswords({ ...all, [server]: [password, ...(all[server] ?? [])] });
  }

  /** Once a server's outcome is known, its other passwords no longer matter. */
  private async settle(server: string): Promise<void> {
    const { [server]: settled, ...others } = await this.unsurePasswords();
    if (settled) await this.keepUnsurePasswords(others);
  }

  private async keepUnsurePasswords(all: Record<string, string[]>): Promise<void> {
    const key = this.key('staffPasswordsUnsure');
    if (Object.keys(all).length) await this.context.secrets.store(key, JSON.stringify(all));
    else await this.context.secrets.delete(key);
  }

  private async maybeOnline(): Promise<boolean> {
    return Object.keys(await this.unsurePasswords()).length > 0;
  }

  private async hasStaffPassword(): Promise<boolean> {
    return Boolean(
      (await this.context.secrets.get(this.key('staffPassword'))) || (await this.maybeOnline())
    );
  }

  /** Empty when this computer has none, undefined when the user chose none. */
  private async staffPassword(): Promise<string | undefined> {
    const known = await this.context.secrets.get(this.key('staffPassword'));
    const { live } = this.remembered ?? {};
    const choices = Object.entries(await this.unsurePasswords()).flatMap(([server, passwords]) =>
      passwords.map((password, index) => ({
        label: server,
        description: index
          ? 'New password from an earlier publish that did not finish'
          : 'New password from a publish that did not finish',
        password
      }))
    );
    if (known) {
      choices.push({
        label: live ? serverName(live) : 'Last finished publish',
        description: 'Password from the last publish that finished',
        password: known
      });
    }
    if (choices.length < 2) return choices[0]?.password ?? '';
    const choice = await vscode.window.showQuickPick(choices, {
      title: 'Which staff password do you want to copy?',
      placeHolder:
        'If one does not work, copy the other. Publishing with a new sign-in settles it.',
      ignoreFocusOut: true
    });
    return choice?.password;
  }

  private async pickKey(): Promise<void> {
    const [file] =
      (await vscode.window.showOpenDialog({
        title: 'Choose your SSH key file',
        openLabel: 'Use this key',
        canSelectMany: false,
        defaultUri: vscode.Uri.file(path.join(homedir(), '.ssh'))
      })) ?? [];
    if (file) await this.post({ type: 'keyPicked', path: file.fsPath });
  }

  /** One publish, undo or ZIP at a time. Every outcome reaches the page. */
  private async work(run: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.busy) return;
    const site = this.key('');
    if (PublishPortalPanel.working.has(site)) {
      await this.post({
        type: 'failed',
        message: 'The earlier publish is still stopping. Try again in a minute.'
      });
      return;
    }
    PublishPortalPanel.working.add(site);
    const controller = new AbortController();
    this.busy = controller;
    await this.post({ type: 'busy' });
    try {
      await run(controller.signal);
    } catch (error) {
      if (!(error instanceof PublishError)) {
        this.deps.logger.warn('Publishing failed.', { error });
      }
      await this.post({
        type: 'failed',
        message:
          controller.signal.aborted && !(error instanceof PublishError)
            ? 'Publishing was cancelled.'
            : messageOf(error),
        log: error instanceof PublishError ? error.log : undefined,
        canRetry: Boolean(this.waiting),
        maybeOnline: await this.maybeOnline()
      });
    } finally {
      this.busy = undefined;
      PublishPortalPanel.working.delete(site);
    }
  }

  private progress = (step: string): void => {
    void this.post({ type: 'progress', step });
  };

  private async release(reuse: boolean): Promise<PreparedRelease | undefined> {
    if (reuse && this.waiting) return this.waiting;
    this.progress('Preparing the website');
    this.waiting = undefined;
    const prepared = await this.deps.prepare();
    if (!prepared) await this.post({ type: 'idle' });
    return prepared;
  }

  private async downloadZip(message: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    const typed = getStringField(message, 'address')?.trim();
    const address = typed ? webAddress(typed) : undefined;
    const release = await this.release(false);
    if (!release) return;
    signal.throwIfAborted();
    const { site, root } = this.deps;
    const target = await vscode.window.showSaveDialog({
      title: 'Save your portal as a ZIP',
      defaultUri: vscode.Uri.file(path.join(root, `portal-${release.version}.zip`)),
      filters: { ZIP: ['zip'] }
    });
    if (!target) {
      await this.post({ type: 'idle' });
      return;
    }
    signal.throwIfAborted();
    const { files } = hostedPackage({
      files: release.files,
      version: release.version,
      formIds: release.forms.map((form) => form.id),
      site,
      address
    });
    await vscode.workspace.fs.writeFile(target, zipFiles(files, `portal-${release.version}`));
    await this.post({ type: 'zipped', path: target.fsPath });
    const reveal = 'Show in folder';
    void vscode.window
      .showInformationMessage(`Portal version ${release.version} is saved as a ZIP.`, reveal)
      .then((choice) =>
        choice === reveal ? vscode.commands.executeCommand('revealFileInOS', target) : undefined
      );
  }

  private publisher(signal: AbortSignal): Pick<PortalPublisher, 'inspect' | 'publish' | 'undo'> {
    const options: PublisherOptions = {
      knownHostsFile: path.join(this.context.globalStorageUri.fsPath, 'known_hosts'),
      progress: this.progress,
      signal,
      confirmHost: async (host, fingerprints) => {
        const trust = 'This Is My Server';
        const choice = await vscode.window.showWarningMessage(
          `Is ${host} your server?`,
          {
            modal: true,
            detail: [
              'You have not connected to this server from here before. It identifies itself with:',
              fingerprints.join('\n'),
              'Your hosting provider’s console can show the same fingerprints. If you continue, only a server with this identity is accepted from now on.'
            ].join('\n\n')
          },
          trust
        );
        return choice === trust;
      },
      confirmReplace: async (host, address) => {
        const replace = 'Replace It';
        const choice = await vscode.window.showWarningMessage(
          `Replace the website on ${host}?`,
          {
            modal: true,
            detail: `This server already runs a website at ${address}, published from another project or computer. A server runs one portal. If you continue, that website goes offline and its earlier versions are removed. FileMaker records are not changed.`
          },
          replace
        );
        return choice === replace;
      }
    };
    return this.deps.createPublisher?.(options) ?? new PortalPublisher(options);
  }

  private async publish(message: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    if (this.deps.isOffline()) {
      throw new PublishError('Offline mode is on. Turn it off to publish.');
    }
    const field = (name: string) => getStringField(message, name) ?? '';
    const target = serverTarget({
      host: field('host'),
      port: field('port'),
      user: field('user'),
      keyPath: field('keyPath')
    });
    const address = webAddress(field('address'));
    const previous = this.remembered;
    const settings =
      message.changeSignIn === true ||
      !this.isLive(previous, target) ||
      !this.deps.connection ||
      previous?.live?.source !== sourceOf(this.deps.connection)
        ? await this.settings(field('username').trim(), field('password'))
        : undefined;

    const remembered: RememberedSite = {
      ...target,
      address,
      username: settings?.username ?? previous?.username
    };
    // Remember what was typed even if this attempt fails; the live site stays recorded as it is.
    await this.context.globalState.update(this.key('publishedSite'), {
      ...remembered,
      ...(previous?.live ? { live: previous.live } : {})
    });
    const owner = await this.owner();
    const publisher = this.publisher(signal);
    const live = previous?.live?.version;
    // A typing mistake should not cost the user a review of every form first.
    const { active, running } = await publisher.inspect(
      target,
      this.deps.site,
      owner,
      address,
      settings ? { sent: true } : { sent: false, live }
    );
    // A version that did go online, although its answer never arrived, is not sent again.
    const release = await this.release(
      message.reuse === true &&
        ![active, running].some((tag) => tag?.split('-')[0] === this.waiting?.version)
    );
    if (!release) return;
    signal.throwIfAborted();
    const warnings = notPublished(release.files);
    const missing = release === this.waiting ? [] : warnings;
    if (missing.length) {
      const go = 'Publish Anyway';
      const choice = await vscode.window.showWarningMessage(
        'Part of this portal will not work on the server yet.',
        { modal: true, detail: missing.join('\n\n') },
        go
      );
      if (choice !== go) {
        await this.post({ type: 'idle' });
        return;
      }
      signal.throwIfAborted();
    }
    this.waiting = release;
    const form = release.forms[0]!;
    const request: PublishRequest = {
      target,
      site: this.deps.site,
      owner,
      address,
      formId: form.id,
      release: {
        version: release.version,
        ...hostedPackage({
          files: release.files,
          version: release.version,
          formIds: release.forms.map((item) => item.id),
          site: this.deps.site,
          address,
          destination: `${owner} ${serverName(target)}`
        })
      },
      ...(settings ? { settings: settings.file, secrets: settings.secrets } : { live })
    };
    const { secrets } = this.context;
    const { url } = await publisher.publish(request).catch(async (error: unknown) => {
      // The website may accept only the new one now, or still the one from before.
      if (error instanceof OnlineError && settings) {
        await this.addUnsurePassword(serverName(target), settings.staffPassword);
      }
      throw error;
    });
    this.waiting = undefined;
    if (settings) await secrets.store(this.key('staffPassword'), settings.staffPassword);
    await this.settle(serverName(target));
    await this.context.globalState.update(this.key('publishedSite'), {
      ...remembered,
      live: {
        ...target,
        address,
        version: release.version,
        url,
        source: settings ? sourceOf(this.deps.connection!) : previous!.live!.source
      }
    });
    await this.post({
      type: 'published',
      version: release.version,
      url,
      pages: release.forms.map(({ id, title }) => ({
        title,
        url: `https://${address}/intake/${id}`,
        staffUrl: `https://${address}/staff/${id}`
      })),
      hasStaffPassword: await this.hasStaffPassword()
    });
  }

  private cloud(message: Record<string, unknown>, signal: AbortSignal) {
    if (this.deps.isOffline()) {
      throw new PublishError('Offline mode is on. Turn it off to create a server.');
    }
    const options = { token: (getStringField(message, 'token') ?? '').trim(), signal };
    return this.deps.createCloud?.(options) ?? new DigitalOcean(options);
  }

  private async cloudPlans(message: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    const cloud = this.cloud(message, signal);
    this.progress('Asking DigitalOcean for its prices');
    this.plans = await cloud.plans();
    await this.post({ type: 'cloudPlans', plans: this.plans });
  }

  /**
   * Orders that were sent but whose servers no page got to show. DigitalOcean bills the account, so
   * every project on this computer mentions them.
   */
  private get openOrders(): OpenOrder[] {
    return this.context.globalState.get<OpenOrder[]>(OPEN_ORDERS) ?? [];
  }

  private shownOrders: string[] = [];

  private async sendOrders(): Promise<void> {
    const orders = this.openOrders;
    this.shownOrders = orders.map(({ key }) => key);
    await this.post({
      type: 'orders',
      orders: orders.map(({ address, id }) => ({
        address,
        url: id ? `${CONSOLE}/${id}` : CONSOLE
      }))
    });
  }

  /** The server costs money, so this is said even when the page is closed. */
  private readonly sayAnyway = (error: unknown): never => {
    if (this.disposed) void vscode.window.showWarningMessage(messageOf(error));
    throw error;
  };

  /** Orders one server after a clear yes to its price. Publishing to it is the usual next step. */
  private async cloudCreate(message: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    const cloud = this.cloud(message, signal);
    const address = webAddress(getStringField(message, 'address') ?? '');
    const plan = this.plans.find(({ slug }) => slug === getStringField(message, 'plan'));
    const region = plan?.regions.find(({ slug }) => slug === getStringField(message, 'region'));
    if (!plan || !region) throw new PublishError('Choose a server and a location first.');
    // The page may have been open for days, so the price is asked for once more.
    this.progress('Checking the price again');
    this.plans = await cloud.plans();
    if (
      !this.plans.some(
        ({ slug, monthly, regions }) =>
          slug === plan.slug &&
          monthly === plan.monthly &&
          regions.some((item) => item.slug === region.slug)
      )
    ) {
      await this.post({ type: 'cloudPlans', plans: this.plans });
      throw new PublishError(
        'DigitalOcean changed its prices or places since you looked. Nothing was ordered. Check the new ones and choose again.'
      );
    }
    const price = `$${plan.monthly.toFixed(2)}`;
    const create = `Create Server for ${price} a Month`;
    const choice = await vscode.window.showWarningMessage(
      `Create a server in your DigitalOcean account for ${price} a month?`,
      {
        modal: true,
        detail: [
          ...(this.openOrders.length
            ? [
                `An earlier order did not finish here, so you may already have a server. Check ${CONSOLE} first.`
              ]
            : []),
          `${plan.memoryGb} GB of memory, ${plan.cpus} CPU, ${plan.diskGb} GB of disk, in ${region.name}.`,
          `DigitalOcean lists it at ${price} a month in US dollars, before tax. DigitalOcean charges your account from now until you delete the server there. Undo or uninstalling this extension does not delete it.`
        ].join('\n\n')
      },
      create
    );
    if (choice !== create) {
      await this.post({ type: 'idle' });
      return;
    }
    this.progress('Ordering the server');
    const key = await cloud.key(this.context.globalStorageUri.fsPath);
    // Written down first, so a server that nobody saw arrive is still mentioned after a restart.
    const orderKey = randomBytes(8).toString('hex');
    const remember = (order?: Omit<OpenOrder, 'key'>) =>
      this.context.globalState.update(OPEN_ORDERS, [
        ...this.openOrders.filter((item) => item.key !== orderKey),
        ...(order ? [{ key: orderKey, ...order }] : [])
      ]);
    await remember({ address });
    const id = await cloud
      .create({ plan, region: region.slug, name: address, publicKey: key.publicKey })
      .catch(async (error: unknown) => {
        // A clear refusal ordered nothing.
        if (error instanceof PublishError && !(error instanceof OrderUnclear)) {
          await remember();
          throw error;
        }
        // Another window may have checked the note while this order was pending; an unclear
        // outcome may be billable, so it is written down again before the list is sent.
        await remember({ address });
        await this.sendOrders();
        return this.sayAnyway(error);
      });
    await remember({ address, id });
    // The offer is used up, so a second click cannot order a second server.
    this.plans = [];
    const saved = {
      ...this.remembered,
      port: 22,
      user: 'root',
      keyPath: key.file,
      address
    };
    await this.context.globalState.update(this.key('publishedSite'), { ...saved, host: '' });
    this.progress('Waiting for the server to start');
    const host = await cloud.address(id).catch(async (error: unknown) => {
      await this.post({ type: 'cloudOrdered', ...saved, host: '' });
      // Written again, in case another window said it was checked while this one waited.
      await remember({ address, id });
      await this.sendOrders();
      return this.sayAnyway(error);
    });
    if (this.disposed) {
      void vscode.window.showInformationMessage(
        `Your DigitalOcean server is ready at ${host}. Open Publish Your Portal to use it.`
      );
    }
    await this.context.globalState.update(this.key('publishedSite'), { ...saved, host });
    await remember();
    await this.sendOrders();
    await this.post({ type: 'cloudReady', ...saved, live: undefined, host });
  }

  /** A random name for this project on this computer. It holds nothing about either. */
  private async owner(): Promise<string> {
    const key = this.key('publishOwner');
    const known = this.context.globalState.get<string>(key);
    if (known) return known;
    const created = randomBytes(12).toString('hex');
    await this.context.globalState.update(key, created);
    return created;
  }

  private isLive(saved: RememberedSite | undefined, target: ServerTarget): boolean {
    const live = saved?.live;
    return live?.host === target.host && live.port === target.port && live.user === target.user;
  }

  private async settings(username: string, typed: string) {
    const { connection } = this.deps;
    if (!connection) {
      throw new PublishError(
        'Choose a FileMaker connection first. The website needs one that signs in to FileMaker directly.'
      );
    }
    if (!/^https:/i.test(connection.dataApiUrl)) throw new PublishError(NEEDS_HTTPS);
    if (!username) throw new PublishError('Enter the FileMaker account the website uses.');
    const password =
      typed || (username === connection.username ? await connection.password() : undefined);
    if (!password) throw new PublishError(`Enter the FileMaker password for ${username}.`);
    // A new sign-in brings a new staff password, so an old one never opens another server.
    const staffPassword = randomBytes(18).toString('base64url');
    return {
      username,
      staffPassword,
      secrets: [password, staffPassword],
      file: portalEnv({
        dataApiUrl: connection.dataApiUrl,
        database: connection.database,
        username,
        password,
        staffPassword
      })
    };
  }

  private async undo(signal: AbortSignal): Promise<void> {
    if (this.deps.isOffline()) {
      throw new PublishError('Offline mode is on. Turn it off to undo a publish.');
    }
    const saved = this.remembered;
    if (!saved?.live) throw new PublishError('Nothing is published from this computer yet.');
    const go = 'Go Back';
    const choice = await vscode.window.showWarningMessage(
      `Return ${saved.live.address} to the version before ${saved.live.version}?`,
      { modal: true, detail: 'FileMaker records are not changed.' },
      go
    );
    if (choice !== go) {
      await this.post({ type: 'idle' });
      return;
    }
    const { version, address, formId } = await this.publisher(signal).undo(
      serverTarget(saved.live),
      this.deps.site,
      await this.owner(),
      saved.live.version
    );
    // Undo runs only when the server is certain about its version, and keeps that one's sign-in.
    await this.settle(serverName(saved.live));
    const url = `https://${address}${formId ? `/intake/${formId}` : '/'}`;
    await this.context.globalState.update(this.key('publishedSite'), {
      ...saved,
      live: { ...saved.live, version, address, url }
    });
    await this.post({ type: 'undone', version, url });
  }

  private async post(message: unknown): Promise<void> {
    if (!this.disposed) await this.panel.webview.postMessage(message);
  }
}

function siteKey({ root, site }: Pick<PublishPortalDeps, 'root' | 'site'>, kind: string): string {
  const folder = createHash('sha256').update(root).digest('hex').slice(0, 16);
  return `filemakerDataApiTools.${kind}.${folder}.${site}`;
}

function sourceOf(connection: { dataApiUrl: string; database: string }): string {
  return JSON.stringify([connection.dataApiUrl, connection.database]);
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Publishing did not finish.';
}

export function renderPublishPortal(
  webview: vscode.Webview,
  context: vscode.ExtensionContext
): string {
  const nonce = createNonce();
  const asset = (name: string) =>
    webview.asWebviewUri(
      vscode.Uri.joinPath(context.extensionUri, 'dist', 'webviews', 'publishPortal', 'ui', name)
    );
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${buildWebviewCsp(webview, { nonce })}" />
  <link rel="stylesheet" href="${asset('fieldStandards.css')}" />
  <link rel="stylesheet" href="${asset('styles.css')}" />
  <title>Publish Your Portal</title>
</head>
<body>
  <main class="container">
    <h1>Publish your portal</h1>
    <p class="subtitle">Choose how to put it online. <span id="siteLabel"></span></p>

    <section id="liveNow" class="live-now hidden" aria-labelledby="liveTitle">
      <h2 id="liveTitle" tabindex="-1">Your portal is online</h2>
      <p id="liveText"></p>
      <ul id="livePages" class="live-pages"></ul>
      <div class="inline-actions">
        <button type="button" class="primary" data-send="openSite">Open the website</button>
        <button type="button" class="secondary hidden" id="copyStaff" data-send="copyStaff">Copy staff password</button>
        <button type="button" class="secondary" id="undoBtn" data-send="undo">Undo last publish</button>
      </div>
    </section>

    <fieldset class="ways">
      <legend>Where should it go?</legend>
      <label class="way"><input type="radio" name="way" id="wayServer" value="server" checked />
        <span><strong>My server</strong><span class="hint">A Linux server on Amazon, Azure, DigitalOcean or elsewhere. We send the site, start it with HTTPS and check it.</span></span></label>
      <label class="way"><input type="radio" name="way" value="cloud" />
        <span><strong>New server on DigitalOcean</strong><span class="hint">No server yet? We create one in your DigitalOcean account, after showing you its price.</span></span></label>
      <label class="way"><input type="radio" name="way" value="zip" />
        <span><strong>Download a ZIP</strong><span class="hint">Everything needed to run it, with instructions. For your IT team or hosting company.</span></span></label>
    </fieldset>

    <form id="serverForm" class="fm-panel" novalidate>
      <div class="form-section">
        <h2>Website address</h2>
        <div class="field">
          <label for="address">Web address</label>
          <input id="address" type="text" autocomplete="off" spellcheck="false" placeholder="portal.example.com" aria-describedby="address-hint" />
          <div id="address-hint" class="hint">Its DNS record must already point to your server. The HTTPS certificate is free and automatic, from Let's Encrypt or ZeroSSL.</div>
        </div>
      </div>
      <div class="form-section">
        <h2>Your server</h2>
        <div class="field-pair">
          <div class="field">
            <label for="host">Server address</label>
            <input id="host" type="text" autocomplete="off" spellcheck="false" placeholder="203.0.113.10" />
          </div>
          <div class="field">
            <label for="user">Sign-in name</label>
            <input id="user" type="text" autocomplete="off" spellcheck="false" placeholder="ubuntu" aria-describedby="user-hint" />
            <div id="user-hint" class="hint">Often ubuntu, ec2-user, azureuser or root.</div>
          </div>
        </div>
        <div class="field">
          <label for="keyPath">SSH key file (optional)</label>
          <div class="with-button">
            <input id="keyPath" type="text" autocomplete="off" spellcheck="false" aria-describedby="keyPath-hint" />
            <button type="button" class="secondary" data-send="pickKey">Browse…</button>
          </div>
          <div id="keyPath-hint" class="hint">The key you got when you created the server. Leave it empty to use your usual key. The key stays on this computer.</div>
        </div>
        <details>
          <summary>Port</summary>
          <div class="field">
            <label for="port">SSH port</label>
            <input id="port" type="text" inputmode="numeric" value="22" autocomplete="off" />
          </div>
        </details>
        <p class="hint">The server needs Linux, Docker 28 or later with Docker Compose, 2 GB of memory, and ports 80 and 443 open. </p>
        <div class="inline-actions"><button type="button" class="secondary" data-send="help">How to set up a server</button></div>
      </div>
      <div class="form-section">
        <h2>FileMaker sign-in for the website</h2>
        <p id="connectionText" class="hint"></p>
        <div id="changeSignInField" class="field hidden">
          <label class="check"><input id="changeSignIn" type="checkbox" /> Change the sign-in the website uses</label>
          <div class="hint">Staff get a new password too.</div>
        </div>
        <div id="signInFields">
          <div class="field-pair">
            <div class="field">
              <label for="username">Account name</label>
              <input id="username" type="text" autocomplete="off" spellcheck="false" />
            </div>
            <div class="field">
              <label for="password">Password</label>
              <input id="password" type="password" autocomplete="off" aria-describedby="password-hint" />
              <div id="password-hint" class="hint"></div>
            </div>
          </div>
          <p class="hint">Use an account made only for the website, with access to only what the forms need. It is saved once in a private file on your server, never in the website's files.</p>
        </div>
      </div>
      <div class="actions">
        <button type="submit" id="publishBtn" class="primary">Publish</button>
      </div>
    </form>

    <section id="openOrder" class="fm-panel hidden" aria-labelledby="openOrderTitle">
      <h2 id="openOrderTitle">Check your DigitalOcean account</h2>
      <p id="openOrderText"></p>
      <div class="inline-actions"><button type="button" id="orderSeen" class="secondary" data-send="orderSeen">I checked it</button></div>
    </section>

    <form id="cloudForm" class="fm-panel hidden" novalidate>
      <p class="hint">New. We have tested this with a stand-in for DigitalOcean, not yet with a live account.</p>
      <div class="field">
        <label for="cloudToken">DigitalOcean access token</label>
        <input id="cloudToken" type="password" autocomplete="off" aria-describedby="cloudToken-hint" />
        <div id="cloudToken-hint" class="hint">Make one in DigitalOcean under API, Tokens. It is used now and never saved, so you can delete it afterward.</div>
        <div class="inline-actions"><button type="button" class="secondary" data-send="help">Which permissions it needs</button></div>
      </div>
      <div class="field">
        <label for="cloudAddress">Web address</label>
        <input id="cloudAddress" type="text" autocomplete="off" spellcheck="false" placeholder="portal.example.com" aria-describedby="cloudAddress-hint" />
        <div id="cloudAddress-hint" class="hint">A name in a domain you own. You point it to the server after the server exists.</div>
      </div>
      <div id="cloudOffer" class="hidden">
        <div class="field-pair">
          <div class="field">
            <label for="cloudPlan">Server and price</label>
            <select id="cloudPlan"></select>
          </div>
          <div class="field">
            <label for="cloudRegion">Location</label>
            <select id="cloudRegion"></select>
          </div>
        </div>
        <p class="hint">Prices come from DigitalOcean, in US dollars before tax. DigitalOcean charges you until you delete the server.</p>
      </div>
      <div class="actions">
        <button type="submit" id="cloudBtn" class="primary">Show prices</button>
      </div>
    </form>

    <form id="zipForm" class="fm-panel hidden" novalidate>
      <div class="field">
        <label for="zipAddress">Web address (optional)</label>
        <input id="zipAddress" type="text" autocomplete="off" spellcheck="false" placeholder="portal.example.com" aria-describedby="zipAddress-hint" />
        <div id="zipAddress-hint" class="hint">Fills in the address for you. The ZIP holds no passwords; START-HERE.md explains where they go.</div>
      </div>
      <div class="actions">
        <button type="submit" id="zipBtn" class="primary">Download ZIP</button>
      </div>
    </form>

    <section id="progress" class="progress hidden" aria-labelledby="progressTitle">
      <h2 id="progressTitle" tabindex="-1">Publishing</h2>
      <ol id="steps" role="status" aria-live="polite"></ol>
      <div class="inline-actions"><button type="button" id="cancelBtn" class="secondary" data-send="cancel">Cancel</button></div>
    </section>

    <section id="problem" class="problem hidden" role="alert">
      <p id="problemText" tabindex="-1"></p>
      <details id="problemDetails"><summary>Technical details</summary><pre id="problemLog"></pre></details>
      <div class="inline-actions">
        <button type="button" id="retryBtn" class="primary">Try again</button>
      </div>
    </section>
    <section id="maybeOnline" class="fm-panel hidden">
      <p>A publish did not finish cleanly, so its website may be online.</p>
      <div class="inline-actions"><button type="button" class="secondary" id="copyStaffAnyway" data-send="copyStaff">Copy staff password</button></div>
    </section>
    <div id="notice" class="hint" role="status" aria-live="polite"></div>
  </main>
  ${versionFooterHtml()}
  <script nonce="${nonce}" src="${asset('index.js')}"></script>
</body>
</html>`;
}
