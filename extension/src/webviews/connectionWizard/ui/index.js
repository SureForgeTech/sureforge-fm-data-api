// @ts-check
/// <reference lib="dom" />

const vscode = acquireVsCodeApi();

document.addEventListener('DOMContentLoaded', () => {
  if (window.__wizardWired) return;
  window.__wizardWired = true;
  // The page script can be evaluated more than once in the same window (a
  // reloaded webview keeps the old listeners). The guard above stops a second
  // pass from posting 'ready' twice and binding every button twice.

  // The HTML template wraps everything in <form id="wizardForm">. If that ever
  // gets refactored away (it did before — silent regression), fall back to
  // document.body so the input/change/submit listeners still install instead
  // of throwing on null and halting the rest of the script (which would skip
  // Save/Test/message bindings below).
  const form = /** @type {HTMLElement} */ (document.getElementById('wizardForm') || document.body);
  const directBtn = /** @type {HTMLButtonElement} */ (document.getElementById('modeDirectBtn'));
  const proxyBtn = /** @type {HTMLButtonElement} */ (document.getElementById('modeProxyBtn'));
  const directFields = /** @type {HTMLElement} */ (document.getElementById('directFields'));
  const proxyFields = /** @type {HTMLElement} */ (document.getElementById('proxyFields'));
  const saveBtn = /** @type {HTMLButtonElement} */ (document.getElementById('saveBtn'));
  const testBtn = /** @type {HTMLButtonElement} */ (document.getElementById('testBtn'));
  const statusEl = /** @type {HTMLElement} */ (document.getElementById('status'));
  const connectBtn = /** @type {HTMLButtonElement} */ (document.getElementById('connectBtn'));
  const nextSteps = /** @type {HTMLElement} */ (document.getElementById('nextSteps'));
  const databaseInput = /** @type {HTMLInputElement} */ (document.getElementById('database'));
  const findFilesPart = /** @type {HTMLElement} */ (document.getElementById('findFiles'));
  const findFilesBtn = /** @type {HTMLButtonElement} */ (document.getElementById('findFilesBtn'));
  const fileStatus = /** @type {HTMLElement} */ (document.getElementById('fileStatus'));
  const fileFilterField = /** @type {HTMLElement} */ (document.getElementById('fileFilterField'));
  const fileFilter = /** @type {HTMLInputElement} */ (document.getElementById('fileFilter'));
  const fileList = /** @type {HTMLElement} */ (document.getElementById('fileList'));
  const templateLockedFields = new Set();

  let authMode = 'direct';
  /** @type {'off'|'warn'|'block'} */
  let testPolicy = 'warn';
  /** @type {{state:'untested'|'success'|'failure'|'stale', message?:string, hash?:string}} */
  let testState = { state: 'untested' };
  /** @type {{id: string, hash: string} | undefined} */
  let pendingTest;
  let pendingConfirmedSave = false;
  let populatingForm = false;
  let formRevision = 0;
  let savedRevision = 0;
  /** @type {number | undefined} */
  let pendingSaveRevision;
  let formStale = false;
  /** Set while the one-click Connect waits for its test, then for the save and the session. */
  let connecting = false;
  let layoutCount;
  /** The connection name this page filled in itself; a name the user typed is never replaced. */
  let suggestedName = '';
  /** @type {{id: string, target: string} | undefined} */
  let pendingFiles;
  let listedFor;
  /** @type {string[]} */
  let files = [];
  let loadedTargetVersion;
  const reopenMessage =
    'This connection was saved while you were editing it. Reopen the connection before saving again.';
  let savedPasswordIdentity;
  function passwordIdentity() {
    const origin = (value) => {
      try {
        return new URL(value).origin;
      } catch {
        return value;
      }
    };
    return JSON.stringify([
      authMode,
      origin(getValue('serverUrl')),
      authMode === 'proxy' ? origin(getValue('proxyEndpoint')) : '',
      authMode === 'direct' ? getValue('username') : '',
      getValue('database').replace(/\.fmp12$/i, '')
    ]);
  }

  // Mode toggle
  directBtn.addEventListener('click', () => {
    if (!populatingForm && authMode !== 'direct') formRevision++;
    authMode = 'direct';
    directBtn.classList.add('active');
    proxyBtn.classList.remove('active');
    directBtn.setAttribute('aria-pressed', 'true');
    proxyBtn.setAttribute('aria-pressed', 'false');
    directFields.classList.add('visible');
    proxyFields.classList.remove('visible');
    onFormChanged();
  });

  proxyBtn.addEventListener('click', () => {
    if (!populatingForm && authMode !== 'proxy') formRevision++;
    const advanced = /** @type {HTMLDetailsElement|null} */ (
      document.querySelector('.advanced-toggle')
    );
    if (advanced) advanced.open = true;
    authMode = 'proxy';
    proxyBtn.classList.add('active');
    directBtn.classList.remove('active');
    proxyBtn.setAttribute('aria-pressed', 'true');
    directBtn.setAttribute('aria-pressed', 'false');
    proxyFields.classList.add('visible');
    directFields.classList.remove('visible');
    onFormChanged();
  });

  // Initialize
  directBtn.classList.add('active');
  directFields.classList.add('visible');

  // Focus the first input so screen-reader + keyboard users land on
  // something actionable immediately, not at the document root.
  const firstInput = /** @type {HTMLInputElement|null} */ (document.getElementById('serverUrl'));
  if (firstInput) {
    firstInput.focus();
  }

  // Track every input edit
  form.addEventListener('input', (event) => {
    if (event.target instanceof HTMLInputElement) event.target.removeAttribute('aria-invalid');
    // Narrowing the list of files is not an edit of the connection.
    if (event.target === fileFilter) {
      renderFiles();
      return;
    }
    if (event.target === databaseInput) {
      suggestName();
      markChosenFile();
    }
    formRevision++;
    onFormChanged();
  });
  form.addEventListener('change', (event) => {
    if (event.target === fileFilter) return;
    formRevision++;
    onFormChanged();
  });

  // Pressing Enter inside an <input> in a <form> would otherwise trigger a
  // navigation/reload of the webview. The CSP blocks inline onsubmit, so we
  // attach the suppression here.
  form.addEventListener('submit', (event) => {
    event.preventDefault();
  });

  // Save
  saveBtn.addEventListener('click', () => {
    if (formStale) {
      showStatus('error', reopenMessage);
      return;
    }
    const data = collectFormData();
    if (!data) {
      return;
    }

    if (connecting) {
      pendingConfirmedSave = false;
      showStatus('info', 'Connect is still running. Wait for it to finish, then save.');
      return;
    }

    const currentHash = hashForm(data);
    const guard = evaluateSaveGuard(currentHash);

    if (guard === 'block') {
      showStatus(
        'error',
        'Save blocked by policy: please run a successful Test Connection on the current values first.'
      );
      return;
    }

    if (guard === 'warn' && !pendingConfirmedSave) {
      showConfirmation();
      return;
    }

    pendingConfirmedSave = false;
    pendingSaveRevision = formRevision;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
    // One save at a time: a second one for a new connection would store it twice.
    connectBtn.disabled = true;
    clearStatus();
    vscode.postMessage({ type: 'save', payload: data });
  });

  // Connect: test, save and open the session in one step.
  connectBtn.addEventListener('click', () => {
    if (formStale) {
      showStatus('error', reopenMessage);
      return;
    }
    const data = collectFormData();
    if (!data) return;
    connecting = true;
    connectBtn.disabled = true;
    connectBtn.textContent = 'Connecting…';
    nextSteps.classList.add('hidden');
    if (testState.state === 'success' && testState.hash === hashForm(data)) saveAndConnect(data);
    else testBtn.click();
    // Another save or test now would store a new connection twice.
    saveBtn.disabled = true;
    testBtn.disabled = true;
  });

  function saveAndConnect(data) {
    // The connection may have been saved from elsewhere while the test ran.
    if (formStale) {
      stopConnecting();
      showStatus('error', reopenMessage);
      return;
    }
    pendingSaveRevision = formRevision;
    saveBtn.disabled = true;
    // A second test now would start a second save.
    testBtn.disabled = true;
    vscode.postMessage({ type: 'save', payload: data, connect: true });
  }

  function stopConnecting() {
    if (connecting) {
      saveBtn.disabled = false;
      if (!pendingTest) testBtn.disabled = false;
    }
    connecting = false;
    hideTestProgress();
    testBtn.disabled = false;
    connectBtn.disabled = false;
    connectBtn.textContent = 'Connect';
  }

  document
    .querySelectorAll('[data-step]')
    .forEach((button) =>
      button.addEventListener('click', () =>
        vscode.postMessage({ type: 'nextStep', step: button.getAttribute('data-step') })
      )
    );

  // Find my files
  findFilesBtn.addEventListener('click', () => {
    if (!getValue('serverUrl')) {
      setFileStatus('Enter the server address first.', true);
      markInvalidField('serverUrl');
      return;
    }
    pendingFiles = { id: newRequestId(), target: filesTarget() };
    findFilesBtn.disabled = true;
    findFilesBtn.textContent = 'Looking…';
    clearFiles();
    setFileStatus('Asking the server for its files…');
    vscode.postMessage({
      type: 'findFiles',
      requestId: pendingFiles.id,
      payload: {
        name: getValue('profileName'),
        authMode,
        serverUrl: getValue('serverUrl'),
        database: getValue('database'),
        apiBasePath: getValue('apiBasePath') || '/fmi/data',
        apiVersionPath: getValue('apiVersionPath') || 'vLatest',
        caBundlePath: getValue('caBundlePath'),
        username: getValue('username'),
        password: getValue('password')
      }
    });
  });

  /** The answers belong to this server and account only. */
  function filesTarget() {
    return JSON.stringify(
      ['serverUrl', 'apiBasePath', 'apiVersionPath', 'username', 'password', 'caBundlePath'].map(
        getValue
      )
    );
  }

  function finishFiles(message) {
    if (!pendingFiles || pendingFiles.id !== message.requestId) return false;
    const { target } = pendingFiles;
    pendingFiles = undefined;
    findFilesBtn.disabled = false;
    findFilesBtn.textContent = 'Find my files';
    if (target !== filesTarget()) {
      setFileStatus('The sign-in details changed. Choose Find my files again.');
      return false;
    }
    listedFor = target;
    return true;
  }

  function setFileStatus(text, isError = false) {
    fileStatus.textContent = text;
    fileStatus.classList.toggle('error-msg', isError);
  }

  function clearFiles() {
    files = [];
    listedFor = undefined;
    fileFilter.value = '';
    fileFilterField.classList.add('hidden');
    fileList.classList.add('hidden');
    fileList.replaceChildren();
    findFilesBtn.className = 'primary';
    setFileStatus('');
  }

  function renderFiles() {
    const wanted = fileFilter.value.trim().toLowerCase();
    const shown = files.filter((name) => name.toLowerCase().includes(wanted));
    fileList.replaceChildren(
      ...shown.map((name) => {
        const label = document.createElement('label');
        label.className = 'file-choice';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'fileChoice';
        radio.value = name;
        radio.addEventListener('change', () => chooseFile(name));
        const text = document.createElement('span');
        text.textContent = name;
        label.append(radio, text);
        return label;
      })
    );
    fileList.classList.toggle('hidden', shown.length === 0);
    // Until there is a list, finding files is the step to take. After that, Connect is.
    findFilesBtn.className = files.length > 0 ? 'secondary' : 'primary';
    if (files.length > 0) {
      setFileStatus(
        shown.length === 0
          ? 'No file matches that filter.'
          : `${files.length} ${files.length === 1 ? 'file' : 'files'} found. Pick one to connect to.`
      );
    }
    markChosenFile();
  }

  function markChosenFile() {
    const chosen = getValue('database').toLowerCase();
    fileList.querySelectorAll('input').forEach((radio) => {
      radio.checked = radio.value.toLowerCase() === chosen;
    });
  }

  function chooseFile(name) {
    if (databaseInput.readOnly) {
      markChosenFile();
      return;
    }
    databaseInput.value = name;
    databaseInput.removeAttribute('aria-invalid');
    suggestName();
    markChosenFile();
    clearStatus();
  }

  function suggestName() {
    const name = getValue('profileName');
    if (name && name !== suggestedName) return;
    suggestedName = getValue('database').replace(/\.fmp12$/i, '');
    setFieldValue('profileName', suggestedName);
  }

  function newRequestId() {
    const randomBytes = window.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  // Test connection
  testBtn.addEventListener('click', () => {
    const data = collectFormData();
    if (!data) {
      return;
    }

    testBtn.disabled = true;
    testBtn.textContent = 'Testing...';
    clearStatus();

    pendingTest = { id: newRequestId(), hash: hashForm(data) };
    vscode.postMessage({ type: 'testConnection', payload: data, requestId: pendingTest.id });
  });

  // Message handling
  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) {
      return;
    }
    const message = event.data;
    if (!message || typeof message.type !== 'string') {
      return;
    }

    switch (message.type) {
      case 'init':
        if (
          message.testPolicy === 'off' ||
          message.testPolicy === 'warn' ||
          message.testPolicy === 'block'
        ) {
          testPolicy = message.testPolicy;
        }
        {
          const notice = document.getElementById('restrictedNotice');
          if (notice) {
            notice.classList.toggle('hidden', message.restricted !== true);
          }
        }
        renderTestState();
        break;

      case 'nameChosen':
        setFieldValue('profileName', message.name);
        break;

      case 'saveSuccess':
        if (message.connecting !== true) stopConnecting();
        if (pendingSaveRevision !== undefined) savedRevision = pendingSaveRevision;
        pendingSaveRevision = undefined;
        if (typeof message.database === 'string') setFieldValue('database', message.database);
        showStatus(
          'success',
          [message.message || 'Profile saved successfully.', message.databaseNotice]
            .filter(Boolean)
            .join(' ')
        );
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Profile';
        break;

      case 'connected':
        stopConnecting();
        clearStatus();
        document.getElementById('nextStepsText').textContent =
          `${message.name} is ready.` +
          (typeof layoutCount === 'number'
            ? ` ${layoutCount} ${layoutCount === 1 ? 'layout is' : 'layouts are'} available to this account.`
            : '');
        nextSteps.classList.remove('hidden');
        nextSteps.scrollIntoView?.({ block: 'nearest' });
        document.getElementById('nextStepsTitle').focus();
        break;

      case 'connectFailed':
        stopConnecting();
        showStatus('error', message.message);
        break;

      case 'filesFound': {
        if (!finishFiles(message)) break;
        files = Array.isArray(message.files)
          ? message.files.filter((name) => typeof name === 'string')
          : [];
        if (files.length === 0) {
          setFileStatus(
            'The server answered, but it shows no files for this account. Check that the file is open on the server, or type its name below.'
          );
          break;
        }
        fileFilterField.classList.toggle('hidden', files.length <= 8);
        if (files.length === 1 && !getValue('database')) {
          chooseFile(files[0]);
          formRevision++;
          onFormChanged();
        }
        renderFiles();
        break;
      }

      case 'filesError':
        if (!finishFiles(message)) break;
        setFileStatus(message.message || 'The files could not be listed.', true);
        if (
          message.field === 'serverUrl' ||
          message.field === 'username' ||
          message.field === 'password'
        )
          markInvalidField(message.field);
        if (message.trust) addTrustButton(fileStatus, message.trust, 'trustCertFromFilesBtn');
        break;

      case 'saveError':
        stopConnecting();
        pendingSaveRevision = undefined;
        showStatus('error', message.message || 'Failed to save profile.');
        if (message.field === 'serverUrl') markInvalidField('serverUrl');
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Profile';
        break;

      case 'testStarted': {
        if (!pendingTest || pendingTest.id !== message.requestId) break;
        showTestProgress('Reaching server…', message.timeoutMs);
        break;
      }

      case 'testProgress': {
        if (!pendingTest || pendingTest.id !== message.requestId) break;
        showTestProgress(message.phase || 'Working…');
        break;
      }

      case 'testSuccess': {
        if (!finishTest(message, 'success')) break;
        if (typeof message.database === 'string') {
          setFieldValue('database', message.database);
          // finishTest matched the pre-normalization form; keep the passed hash aligned with the
          // hosted name now shown so Test → Save is not treated as an untested edit.
          const normalized = collectFormData(false);
          if (normalized) testState = { state: 'success', hash: hashForm(normalized) };
        }
        layoutCount = message.layoutCount;
        if (connecting) {
          showTestProgress('Saving and connecting…');
          testBtn.disabled = true;
          saveAndConnect(collectFormData());
          break;
        }
        showStatus(
          'success',
          [message.message || 'Connection successful.', message.databaseNotice]
            .filter(Boolean)
            .join(' ')
        );
        break;
      }

      case 'testError': {
        if (!finishTest(message, 'failure')) break;
        if (connecting) stopConnecting();
        showStatus('error', message.message || 'Connection failed.');
        if (message.field === 'serverUrl') markInvalidField('serverUrl');
        // The actionable message is shown once, here, with the way to act on it.
        if (message.trust) addTrustButton(statusEl, message.trust, 'trustCertFromErrorBtn');
        break;
      }

      case 'certificateNotice':
        showStatus('warning', message.message);
        break;
      case 'certificateState':
        renderCertificateState(message.payload, message.requestId);
        break;

      // The host picked a CA certificate file, or the user cancelled the dialog
      // and the answer is an empty path. Setting the value does not fire an
      // input event, so the form is told about it: the last test is stale now.
      case 'caBundlePicked': {
        const caBundlePath = /** @type {HTMLInputElement|null} */ (
          document.getElementById('caBundlePath')
        );
        if (caBundlePath) {
          const path = typeof message.path === 'string' ? message.path : '';
          if (caBundlePath.value !== path) formRevision++;
          caBundlePath.value = path;
        }
        onFormChanged();
        break;
      }

      case 'checkDraft':
        vscode.postMessage({
          type: 'draftState',
          requestId: message.requestId,
          edited: formRevision !== savedRevision
        });
        break;

      case 'refreshAddProfile':
        if (formRevision === 0) vscode.postMessage({ type: 'refreshAddProfile' });
        break;

      case 'loadProfile':
        if (message.onlyIfPristine && formRevision !== 0) break;
        saveBtn.disabled = message.saving === true;
        saveBtn.textContent = saveBtn.disabled ? 'Saving...' : 'Save Profile';
        if (
          (message.refreshAfterSave || message.preserveDraft) &&
          loadedTargetVersion === message.targetVersion &&
          formRevision !== savedRevision
        ) {
          pendingSaveRevision = undefined;
          if (message.refreshAfterSave) {
            formStale = true;
            showStatus(
              'error',
              message.saveError ? `${message.saveError} ${reopenMessage}` : reopenMessage
            );
          } else {
            showStatus('error', message.saveError);
          }
          break;
        }
        loadedTargetVersion = message.targetVersion;
        formStale = false;
        formRevision = savedRevision = 0;
        pendingSaveRevision = undefined;
        clearTemplateState();
        pendingTest = undefined;
        testState = { state: 'untested' };
        resetTestButton();
        clearStatus();
        stopConnecting();
        nextSteps.classList.add('hidden');
        suggestedName = '';
        pendingFiles = undefined;
        findFilesBtn.disabled = false;
        findFilesBtn.textContent = 'Find my files';
        clearFiles();
        savedPasswordIdentity = undefined;
        setFieldValue('password', '');
        setFieldValue('proxyApiKey', '');
        document.getElementById('password').placeholder = '';
        form
          .querySelectorAll('[aria-invalid]')
          .forEach((input) => input.removeAttribute('aria-invalid'));
        if (!message.payload) {
          form.querySelectorAll('details').forEach((details) => {
            details.open = false;
          });
        }
        populateForm(message.payload ?? {});
        savedPasswordIdentity = message.hasPassword ? passwordIdentity() : undefined;
        document.getElementById('password').placeholder = message.hasPassword
          ? '••••••• (saved)'
          : '';
        if (message.saveError) showStatus('error', message.saveError);
        break;

      case 'loadTemplate':
        if (formRevision !== 0) break;
        populateForm(message.payload && message.payload.template);
        applyTemplateState(message.payload);
        break;

      case 'templateWarning':
        showStatus('warning', message.message || 'Profile template could not be used.');
        break;

      // A failure the host did not expect (the panel could not read the profiles, for
      // example). It is shown in the same status line as the save and test failures.
      case 'error':
        showStatus('error', message.message || 'Something went wrong.');
        break;
    }
  });

  const manageTrustBtn = document.getElementById('manageTrustBtn');
  if (manageTrustBtn) {
    manageTrustBtn.addEventListener('click', () =>
      vscode.postMessage({ type: 'manageWorkspaceTrust' })
    );
  }

  // Certificate trust is kept by the extension host and changed only through its review dialog;
  // the page just shows it and asks for a review. It is never part of the form data.
  let certPin = undefined;
  let legacyTls = false;
  const certificateStatus = document.getElementById('certificateStatus');
  const reviewCertBtn = document.getElementById('reviewCertBtn');
  const forgetCertBtn = document.getElementById('forgetCertBtn');
  const legacyTlsWarning = document.getElementById('legacyTlsWarning');
  const convertCertBtn = document.getElementById('convertCertBtn');
  const stopSkippingBtn = document.getElementById('stopSkippingBtn');

  function renderCertificateState(state, requestId) {
    const test = pendingTest;
    const data = test && test.id === requestId ? collectFormData(false) : null;
    // Only the test's own certificate retry can update its snapshot, and only before any form edit.
    const retry = data && hashForm(data) === test.hash;
    certPin = state && state.pin ? state.pin : undefined;
    legacyTls = Boolean(state && state.legacy);
    if (retry) test.hash = hashForm(data);
    if (certificateStatus) {
      certificateStatus.textContent = certPin
        ? 'Trusted by you: the certificate with SHA-256 ' +
          certPin.sha256.toUpperCase().replace(/(..)(?=.)/g, '$1:') +
          (certPin.allowExpired ? ' (you accepted that it is expired or not yet valid).' : '.') +
          ' No VS Code setting change is needed. A trusted certificate requires a direct connection without a proxy.'
        : "No certificate has been trusted by hand. The server's certificate is checked the normal way.";
    }
    if (forgetCertBtn) forgetCertBtn.classList.toggle('hidden', !certPin);
    if (legacyTlsWarning) legacyTlsWarning.classList.toggle('hidden', !legacyTls);
    if (certPin || legacyTls) {
      const certificates = document.getElementById('certificateOptions');
      if (certificates) certificates.open = true;
    }
    onFormChanged();
  }

  function addTrustButton(target, kind, id) {
    const trustBtn = document.createElement('button');
    trustBtn.type = 'button';
    trustBtn.id = id;
    trustBtn.className = 'secondary';
    trustBtn.textContent = kind === 'retrust' ? 'Review and re-trust' : 'Trust this certificate…';
    trustBtn.addEventListener('click', () => {
      // Reviewing a certificate needs only the address; the file may not be chosen yet.
      if (id === 'trustCertFromFilesBtn') findFilesBtn.click();
      else reviewCertificate('reviewCertificate');
    });
    target.appendChild(document.createElement('br'));
    target.appendChild(trustBtn);
  }

  function reviewCertificate(type) {
    const data = collectFormData();
    if (!data) {
      return;
    }
    vscode.postMessage({ type, payload: data });
  }

  if (reviewCertBtn)
    reviewCertBtn.addEventListener('click', () => reviewCertificate('reviewCertificate'));
  if (convertCertBtn)
    convertCertBtn.addEventListener('click', () => reviewCertificate('convertLegacyCertificate'));
  if (forgetCertBtn)
    forgetCertBtn.addEventListener('click', () =>
      vscode.postMessage({ type: 'forgetCertificate' })
    );
  if (stopSkippingBtn)
    stopSkippingBtn.addEventListener('click', () =>
      vscode.postMessage({ type: 'stopSkippingCertificateChecks' })
    );

  // "Browse…" for the custom CA certificate file: the page cannot open a file
  // dialog itself, so it asks the host for the file and is told the path back.
  const pickCaBundleBtn = document.getElementById('pickCaBundle');
  if (pickCaBundleBtn) {
    pickCaBundleBtn.addEventListener('click', () => vscode.postMessage({ type: 'pickCaBundle' }));
  }

  function markInvalidField(id) {
    const input = document.getElementById(id);
    const details = /** @type {HTMLDetailsElement|null} */ (input.closest('details'));
    if (details) details.open = true;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  }

  function collectFormData(reportMissing = true) {
    const requiredFields = [
      ['profileName', 'Profile name'],
      ['serverUrl', 'Server URL'],
      ['database', 'Database name'],
      authMode === 'direct' ? ['username', 'Username'] : ['proxyEndpoint', 'Proxy endpoint']
    ];
    const missing = requiredFields.find(([id]) => !getValue(id));
    if (missing) {
      if (reportMissing) {
        const [id, label] = missing;
        showStatus('error', `${label} is required.`);
        markInvalidField(id);
      }
      return null;
    }

    const name = getValue('profileName');
    const serverUrl = getValue('serverUrl');
    const database = getValue('database');
    const apiBasePath = getValue('apiBasePath');
    const apiVersionPath = getValue('apiVersionPath');

    const data = {
      name,
      authMode,
      serverUrl,
      database,
      apiBasePath: apiBasePath || '/fmi/data',
      apiVersionPath: apiVersionPath || 'vLatest',
      caBundlePath: getValue('caBundlePath')
    };

    if (authMode === 'direct') {
      const username = getValue('username');
      const password = getValue('password');
      return { ...data, username, password };
    }

    const proxyEndpoint = getValue('proxyEndpoint');
    const proxyApiKey = getValue('proxyApiKey');
    return { ...data, proxyEndpoint, proxyApiKey };
  }

  function populateForm(profile) {
    if (!profile) return;
    populatingForm = true;
    setFieldValue('profileName', profile.name || '');
    setFieldValue('serverUrl', profile.serverUrl || '');
    setFieldValue('database', profile.database || '');
    const apiBasePath = profile.apiBasePath || '/fmi/data';
    const apiVersionPath = profile.apiVersionPath || 'vLatest';
    setFieldValue('apiBasePath', apiBasePath);
    setFieldValue('apiVersionPath', apiVersionPath);

    // The Advanced server options block is collapsed by default. If the saved
    // profile carries non-default values, open it so the user can see what they
    // previously set — otherwise editing an existing profile would look like
    // those values vanished.
    if (apiBasePath !== '/fmi/data' || apiVersionPath !== 'vLatest') {
      const advanced = /** @type {HTMLDetailsElement|null} */ (
        document.querySelector('.advanced-toggle')
      );
      if (advanced) advanced.open = true;
    }

    // Certificate options come from the saved profile only (never from the workspace template).
    // Open the section when either is set so a saved insecure choice is visible, not hidden.
    setFieldValue('caBundlePath', profile.caBundlePath || '');
    if (profile.caBundlePath || profile.pinnedCertSha256 || profile.allowSelfSigned === true) {
      const certificates = /** @type {HTMLDetailsElement|null} */ (
        document.getElementById('certificateOptions')
      );
      if (certificates) certificates.open = true;
    }

    if (profile.authMode === 'proxy') {
      proxyBtn.click();
    } else {
      directBtn.click();
    }
    setFieldValue('proxyEndpoint', profile.proxyEndpoint || '');
    setFieldValue('username', profile.username || '');
    populatingForm = false;
    onFormChanged();
  }

  function getValue(id) {
    const el = /** @type {HTMLInputElement|null} */ (document.getElementById(id));
    return el ? (id === 'password' || id === 'proxyApiKey' ? el.value : el.value.trim()) : '';
  }

  function setFieldValue(id, value) {
    const el = /** @type {HTMLInputElement|null} */ (document.getElementById(id));
    if (el) el.value = value;
  }

  function applyTemplateState(payload) {
    clearTemplateState();
    showTemplateBanner(
      Array.isArray(payload && payload.hosts) ? payload.hosts : [],
      payload?.sourcePath
    );

    const lockedFields = Array.isArray(payload && payload.lockedFields) ? payload.lockedFields : [];
    for (const field of lockedFields) {
      lockTemplateField(String(field));
    }
  }

  function clearTemplateState() {
    hideTemplateBanner();
    for (const field of templateLockedFields) {
      unlockTemplateField(String(field));
    }
    templateLockedFields.clear();
  }

  function showTemplateBanner(hosts, sourcePath) {
    let banner = document.getElementById('profileTemplateBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'profileTemplateBanner';
      banner.className = 'template-banner';
      banner.setAttribute('role', 'status');
      const subtitle = document.querySelector('.subtitle');
      if (subtitle?.parentElement) {
        subtitle.insertAdjacentElement('afterend', banner);
      } else {
        form.insertBefore(banner, form.firstChild);
      }
    }
    // The workspace file chose this address, not you. Name it so it can be checked.
    const serverNotice =
      hosts.length > 0
        ? ' It points at ' +
          hosts.join(', ') +
          '. Check that this is your server before entering a password.'
        : '';
    banner.textContent =
      sourcePath === 'adk.json'
        ? 'Details read from adk.json.' +
          serverNotice +
          " Claris's documentation says the ADK signs in with a full-access account; for a web portal use an account limited to the Data API."
        : 'Using template from .filemaker/profile-template.json.' + serverNotice;
    banner.style.display = '';
  }

  function hideTemplateBanner() {
    const banner = document.getElementById('profileTemplateBanner');
    if (banner) {
      banner.style.display = 'none';
      banner.textContent = '';
    }
  }

  function lockTemplateField(id) {
    const el = /** @type {HTMLInputElement|null} */ (document.getElementById(id));
    if (!el) return;

    el.readOnly = true;
    el.setAttribute('aria-readonly', 'true');
    el.classList.add('template-locked-input');
    el.closest('.field')?.classList.add('template-locked');
    templateLockedFields.add(id);

    if (id === 'apiBasePath' || id === 'apiVersionPath') {
      const advanced = /** @type {HTMLDetailsElement|null} */ (
        document.querySelector('.advanced-toggle')
      );
      if (advanced) advanced.open = true;
    }
  }

  function unlockTemplateField(id) {
    const el = /** @type {HTMLInputElement|null} */ (document.getElementById(id));
    if (!el) return;

    el.readOnly = false;
    el.removeAttribute('aria-readonly');
    el.classList.remove('template-locked-input');
    el.closest('.field')?.classList.remove('template-locked');
  }

  function showStatus(type, message) {
    statusEl.className = 'status ' + type;
    statusEl.textContent = message;
  }

  function clearStatus() {
    statusEl.className = 'status';
    statusEl.textContent = '';
  }

  function resetTestButton() {
    hideTestProgress();
    testBtn.disabled = false;
    testBtn.textContent = 'Test Connection';
  }

  function finishTest(message, result) {
    if (!pendingTest || pendingTest.id !== message.requestId) return false;
    const { hash } = pendingTest;
    pendingTest = undefined;
    resetTestButton();
    const data = collectFormData(false);
    if (!data || hashForm(data) !== hash) {
      if (connecting) stopConnecting();
      testState = { state: 'stale' };
      showStatus('warning', 'The form changed during the test. Test the current values again.');
      renderTestState();
      return false;
    }
    testState = { state: result, hash };
    renderTestState();
    return true;
  }

  function onFormChanged() {
    if (populatingForm) return;
    if (savedPasswordIdentity) {
      document.getElementById('password').placeholder =
        passwordIdentity() === savedPasswordIdentity
          ? '••••••• (saved)'
          : 'Enter the password again';
    }
    vscode.postMessage({
      type: 'addressChanged',
      payload: {
        authMode,
        serverUrl: getValue('serverUrl'),
        proxyEndpoint: getValue('proxyEndpoint')
      }
    });
    pendingConfirmedSave = false;
    nextSteps.classList.add('hidden');
    findFilesPart.classList.toggle('hidden', authMode === 'proxy');
    if (listedFor !== undefined && listedFor !== filesTarget()) clearFiles();
    if (testState.state === 'success' || testState.state === 'failure') {
      const data = collectFormData(false);
      const newHash = data ? hashForm(data) : undefined;
      if (newHash !== testState.hash) {
        testState = { state: 'stale', message: testState.message };
      }
    }
    renderTestState();
  }

  function showTestProgress(phase, timeoutMs) {
    let el = document.getElementById('testProgress');
    if (!el) {
      el = document.createElement('div');
      el.id = 'testProgress';
      el.className = 'test-progress';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      const buttonsContainer = saveBtn.parentElement;
      if (buttonsContainer) {
        buttonsContainer.insertBefore(el, saveBtn);
      } else {
        document.body.appendChild(el);
      }
    }
    const timeoutHint =
      typeof timeoutMs === 'number' && timeoutMs > 0
        ? ` (timeout ${Math.round(timeoutMs / 1000)}s)`
        : '';

    // Build the spinner + label via DOM APIs (textContent is safe; innerHTML with
    // a postMessage-sourced phase string trips CodeQL's client-side-XSS check).
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
    const spinner = document.createElement('span');
    spinner.className = 'test-progress-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'test-progress-text';
    text.textContent = `${phase}${timeoutHint}`;
    el.appendChild(spinner);
    el.appendChild(text);
    el.style.display = '';
  }

  function hideTestProgress() {
    const el = document.getElementById('testProgress');
    if (el) {
      el.style.display = 'none';
      el.textContent = '';
    }
  }

  function renderTestState() {
    let badge = document.getElementById('testBadge');
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'testBadge';
      badge.className = 'test-badge';
      const buttonsContainer = saveBtn.parentElement;
      if (buttonsContainer) {
        buttonsContainer.insertBefore(badge, saveBtn);
      } else {
        document.body.appendChild(badge);
      }
    }

    let label = '';
    let cls = 'test-badge';
    switch (testState.state) {
      case 'untested':
        label = testPolicy === 'off' ? '' : '⚪ Connection not tested';
        cls += ' untested';
        break;
      case 'success':
        label = '🟢 Test passed';
        cls += ' success';
        break;
      case 'failure':
        // The reason is shown once, in the message box below; the badge only says the result.
        label = '🔴 Test failed';
        cls += ' failure';
        break;
      case 'stale':
        label = '🟡 Edits since last test';
        cls += ' stale';
        break;
    }
    badge.textContent = label;
    badge.className = cls;
    badge.style.display = label ? '' : 'none';
  }

  /**
   * @param {string} hash
   * @returns {'ok'|'warn'|'block'}
   */
  function evaluateSaveGuard(hash) {
    if (testPolicy === 'off') return 'ok';
    const passed = testState.state === 'success' && testState.hash === hash;
    if (passed) return 'ok';
    return testPolicy === 'block' ? 'block' : 'warn';
  }

  function showConfirmation() {
    showStatus('warning', 'Test the connection first, or choose Save anyway.');
    const button = document.createElement('button');
    button.id = 'saveAnywayBtn';
    button.type = 'button';
    button.textContent = 'Save anyway';
    button.addEventListener('click', () => {
      pendingConfirmedSave = true;
      saveBtn.click();
    });
    statusEl.appendChild(button);
  }

  /**
   * @param {Record<string, unknown>} data
   * @returns {string}
   */
  function hashForm(data) {
    // This comparison stays in page memory. Changing credentials also invalidates a test.
    const subset = {
      name: data.name,
      authMode: data.authMode,
      serverUrl: data.serverUrl,
      database: data.database,
      apiBasePath: data.apiBasePath,
      apiVersionPath: data.apiVersionPath,
      username: data.username,
      password: data.password,
      proxyApiKey: data.proxyApiKey,
      proxyEndpoint: data.proxyEndpoint,
      caBundlePath: data.caBundlePath,
      // Trusting a different certificate means the earlier test no longer proves the connection.
      pinnedCert: certPin ? certPin.sha256 : undefined,
      legacyTls: legacyTls
    };
    return JSON.stringify(subset);
  }

  // Tell the extension we're ready
  vscode.postMessage({ type: 'ready' });
});
