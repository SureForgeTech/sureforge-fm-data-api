(function () {
  // @ts-ignore provided by VS Code
  const vscode = acquireVsCodeApi();
  /** @returns {any} */
  const el = (id) => document.getElementById(id);
  const show = (id, visible) => el(id).classList.toggle('hidden', !visible);
  const value = (id) => el(id).value.trim();
  let busy = false;
  let live = false;
  let maybeOnline = false;
  let connectionChanged = false;
  /** The server the live website runs on, as the form writes it. */
  let liveServer = '';
  let connection;
  let lastRequest;
  /** @type {Array<{slug: string, memoryGb: number, cpus: number, diskGb: number, monthly: number, regions: Array<{slug: string, name: string}>}>} */
  let plans = [];

  function chosenWay() {
    return document.querySelector('input[name="way"]:checked')?.getAttribute('value');
  }

  const nameOf = (host, user, port) => JSON.stringify([host, user, String(port || 22)]);
  const server = () => nameOf(value('host'), value('user'), value('port'));

  function render() {
    const way = chosenWay();
    show('serverForm', way === 'server');
    show('zipForm', way === 'zip');
    show('cloudForm', way === 'cloud');
    show('cloudOffer', plans.length > 0);
    el('cloudBtn').textContent = plans.length ? 'Create server…' : 'Show prices';
    // Another server has no sign-in yet.
    const needsSignIn = !live || connectionChanged || server() !== liveServer;
    show('changeSignInField', !needsSignIn);
    show('signInFields', needsSignIn || el('changeSignIn').checked);
    el('publishBtn').textContent = live ? 'Publish again' : 'Publish';
    for (const id of ['publishBtn', 'zipBtn', 'cloudBtn', 'retryBtn', 'undoBtn', 'orderSeen'])
      el(id).disabled = busy;
    show('cancelBtn', busy);
    // A first version may be online although this page cannot show it as live.
    show('maybeOnline', maybeOnline && !live);
    el('password-hint').textContent =
      connection && value('username') === connection.username
        ? `Leave empty to use the password saved with ${connection.name}.`
        : '';
  }

  function finish() {
    busy = false;
    for (const item of el('steps').children) item.classList.remove('current');
    render();
  }

  function addStep(text) {
    const steps = el('steps');
    for (const item of steps.children) item.classList.remove('current');
    const item = document.createElement('li');
    item.className = 'current';
    item.textContent = text;
    steps.append(item);
  }

  /** @param {{version: string, url: string, pages?: Array<{title: string, url: string, staffUrl: string}>}} site */
  function showLive(site, text) {
    live = true;
    el('changeSignIn').checked = false;
    el('password').value = '';
    show('liveNow', true);
    el('liveText').textContent = text;
    el('livePages').replaceChildren(
      ...(site.pages ?? []).map((page) => {
        const item = document.createElement('li');
        const title = document.createElement('strong');
        title.textContent = page.title;
        const address = document.createElement('code');
        address.textContent = page.url;
        const staff = document.createElement('code');
        staff.textContent = page.staffUrl;
        item.append(title, address, 'Staff area (sign in as staff):', staff);
        return item;
      })
    );
    render();
  }

  /** Runs with the click itself, so the page never takes the keyboard from a later question. */
  function start() {
    busy = true;
    el('steps').replaceChildren();
    show('progress', true);
    show('problem', false);
    el('notice').textContent = '';
    render();
    focusOn('progressTitle');
  }

  function focusOn(id) {
    // VS Code may be asking a question by now, and that keeps the keyboard.
    if (document.hasFocus()) el(id).focus();
    el(id).scrollIntoView?.({ block: 'nearest' });
  }

  function send(request) {
    if (busy) return;
    lastRequest = request;
    vscode.postMessage(request);
    start();
  }

  document.querySelectorAll('[data-send]').forEach((button) =>
    button.addEventListener('click', () => {
      el('notice').textContent = '';
      const type = button.getAttribute('data-send');
      vscode.postMessage({ type });
      if (type === 'undo') start();
    })
  );
  document
    .querySelectorAll('input[name="way"]')
    .forEach((radio) => radio.addEventListener('change', render));
  el('changeSignIn').addEventListener('change', render);
  for (const id of ['username', 'host', 'user', 'port']) el(id).addEventListener('input', render);

  function fill(id, items) {
    const before = el(id).value;
    el(id).replaceChildren(
      ...items.map(([key, text]) => {
        const option = document.createElement('option');
        option.value = key;
        option.textContent = text;
        return option;
      })
    );
    if (items.some(([key]) => key === before)) el(id).value = before;
  }

  function offer(next) {
    plans = next;
    fill(
      'cloudPlan',
      plans.map((plan) => [
        plan.slug,
        `$${plan.monthly.toFixed(2)} a month: ${plan.memoryGb} GB memory, ${plan.cpus} CPU, ${plan.diskGb} GB disk`
      ])
    );
    offerRegions();
    render();
  }

  /** The new server's sign-in, and no offer left to order a second one from. */
  function fillServer(message) {
    el('cloudToken').value = '';
    offer([]);
    for (const id of ['host', 'user', 'keyPath', 'address']) el(id).value = message[id];
    el('port').value = String(message.port);
    el('wayServer').checked = true;
    render();
  }

  function offerRegions() {
    const plan = plans.find(({ slug }) => slug === el('cloudPlan').value);
    fill('cloudRegion', plan?.regions.map(({ slug, name }) => [slug, name]) ?? []);
  }

  function publishRequest(reuse) {
    return {
      type: 'publish',
      address: value('address'),
      host: value('host'),
      user: value('user'),
      port: value('port'),
      keyPath: value('keyPath'),
      username: el('username').value,
      password: el('password').value,
      changeSignIn: !live || connectionChanged || el('changeSignIn').checked,
      reuse
    };
  }

  el('serverForm').addEventListener('submit', (event) => {
    event.preventDefault();
    send(publishRequest(false));
  });
  el('cloudPlan').addEventListener('change', offerRegions);
  el('cloudForm').addEventListener('submit', (event) => {
    event.preventDefault();
    send({
      type: plans.length ? 'cloudCreate' : 'cloudPlans',
      token: value('cloudToken'),
      address: value('cloudAddress'),
      plan: el('cloudPlan').value,
      region: el('cloudRegion').value
    });
  });
  el('zipForm').addEventListener('submit', (event) => {
    event.preventDefault();
    send({ type: 'zip', address: value('zipAddress') });
  });
  // What was corrected in the form counts, so the request is built again.
  el('retryBtn').addEventListener('click', () =>
    send(lastRequest?.type === 'publish' ? publishRequest(true) : lastRequest)
  );

  window.addEventListener('message', ({ data: message }) => {
    switch (message.type) {
      case 'init': {
        connection = message.connection;
        el('siteLabel').textContent = message.siteLabel ? `Environment: ${message.siteLabel}.` : '';
        el('connectionText').textContent = connection
          ? `The website reads and writes ${connection.database} on ${connection.server}.`
          : 'Connect to FileMaker first. The website needs a connection that signs in to FileMaker directly.';
        const saved = message.saved ?? {};
        for (const id of ['host', 'user', 'keyPath', 'address']) el(id).value = saved[id] ?? '';
        el('port').value = String(saved.port ?? 22);
        el('username').value = saved.username ?? connection?.username ?? '';
        show('copyStaff', message.hasStaffPassword);
        maybeOnline = message.maybeOnline === true;
        if (saved.live) {
          // The form can hold another server, from a publish there that failed.
          liveServer = nameOf(saved.live.host, saved.live.user, saved.live.port);
          showLive(saved.live, `Version ${saved.live.version} is live at ${saved.live.url}.`);
          connectionChanged = message.connectionChanged === true;
          if (connectionChanged) {
            el('connectionText').textContent =
              `Your connection changed since the last publish. The website still uses the earlier FileMaker file. Publish again to switch it to ${connection.database} on ${connection.server}.`;
          }
        }
        render();
        break;
      }
      case 'keyPicked':
        el('keyPath').value = message.path;
        break;
      case 'busy':
        if (!busy) start();
        break;
      case 'progress':
        addStep(message.step);
        break;
      case 'idle':
        finish();
        show('progress', false);
        break;
      case 'cloudPlans':
        finish();
        show('progress', false);
        offer(message.plans);
        focusOn('cloudPlan');
        break;
      case 'orders':
        show('openOrder', message.orders.length > 0);
        el('openOrderText').textContent = message.orders
          .map(
            ({ address, url }) =>
              `An order for ${address} was sent, but this page never saw the server start. If it exists, DigitalOcean charges for it until you delete it. Look at ${url}.`
          )
          .join(' ');
        break;
      case 'cloudOrdered':
        // The server exists without a known address. What is known is filled in.
        fillServer(message);
        break;
      case 'cloudReady':
        finish();
        show('progress', false);
        fillServer(message);
        el('notice').textContent =
          `Your server is ready at ${message.host}. Where you manage your domain, add an A record for ${message.address} that points to ${message.host}. Then select Publish. The server finishes setting up in about two minutes.`;
        focusOn('address');
        break;
      case 'zipped':
        finish();
        show('progress', false);
        el('notice').textContent =
          `Saved to ${message.path}. Open START-HERE.md inside it for the steps.`;
        break;
      case 'published':
        finish();
        show('progress', false);
        show('copyStaff', message.hasStaffPassword);
        liveServer = server();
        if (connectionChanged) {
          connectionChanged = false;
          el('connectionText').textContent =
            `The website reads and writes ${connection.database} on ${connection.server}.`;
        }
        showLive(
          message,
          `Version ${message.version} is live. We opened the form page to check it.`
        );
        focusOn('liveTitle');
        break;
      case 'undone':
        finish();
        show('progress', false);
        showLive(message, `Version ${message.version} is live again at ${message.url}.`);
        focusOn('liveTitle');
        break;
      case 'failed':
        finish();
        show('problem', true);
        el('problemText').textContent = message.message;
        el('problemLog').textContent = message.log ?? '';
        show('problemDetails', Boolean(message.log));
        // Before anything is prepared, Publish itself is the way to try again.
        // Some failures say nothing about it, so what is known stays.
        maybeOnline = message.maybeOnline ?? maybeOnline;
        render();
        show('retryBtn', message.canRetry === true && lastRequest?.type === 'publish');
        focusOn('problemText');
        break;
      case 'notice':
        el('notice').textContent = message.message;
        break;
      default:
        break;
    }
  });

  render();
  vscode.postMessage({ type: 'ready' });
})();
