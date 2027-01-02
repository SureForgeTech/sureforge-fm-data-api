const vscode = acquireVsCodeApi();

const state = {
  running: false,
  profiles: [],
  activeProfileId: undefined,
  defaults: undefined,
  layoutsByProfile: new Map(),
  scriptsByProfile: new Map(),
  scriptRunnerEnabled: true,
  includeAuthByDefault: false,
  parameterBuilderEnabled: true,
  // The connection and the layout the record ID in the box belongs to. A record ID names one
  // record of one layout on one connection, so it is only ever sent with that connection and
  // that layout.
  recordOwner: undefined,
  // The layout each connection settles on, asked for when the list of that connection was
  // requested. A connection that offers the layout the user had chosen keeps it, so a run does
  // not go out against a layout the user did not choose.
  requestedLayoutByProfile: new Map()
};

const PARAMETER_VALUE_TYPES = ['string', 'number', 'bool', 'json'];

const profileSelect = document.getElementById('profileSelect');
const layoutSelect = document.getElementById('layoutSelect');
const recordIdInput = document.getElementById('recordIdInput');
const scriptNameInput = document.getElementById('scriptNameInput');
const scriptNameList = document.getElementById('scriptNameList');
const scriptParamInput = document.getElementById('scriptParamInput');
const timeoutSecondsInput = document.getElementById('timeoutSecondsInput');
const buildParameterButton = document.getElementById('buildParameterButton');
const parameterBuilderPanel = document.getElementById('parameterBuilderPanel');
const parameterRows = document.getElementById('parameterRows');
const addParameterRowButton = document.getElementById('addParameterRowButton');
const parameterPreview = document.getElementById('parameterPreview');
const parameterBuilderStatus = document.getElementById('parameterBuilderStatus');
const applyParameterButton = document.getElementById('applyParameterButton');
const closeParameterBuilderButton = document.getElementById('closeParameterBuilderButton');
const includeAuthCheckbox = document.getElementById('includeAuthCheckbox');
const runButton = document.getElementById('runButton');
const status = document.getElementById('status');
const summary = document.getElementById('summary');
const rawResult = document.getElementById('rawResult');
const scriptRunnerPanels = Array.from(document.querySelectorAll('.panel'));
const scriptRunnerSkeleton = createLoadingSkeleton(['short', 'long', 'medium', 'long']);
let scriptRunnerReady = false;
let parameterRowCounter = 0;

const scriptRunnerHeader = document.querySelector('.header');
if (scriptRunnerHeader && scriptRunnerPanels.length > 0) {
  scriptRunnerHeader.insertAdjacentElement('afterend', scriptRunnerSkeleton);
  setElementsVisible(scriptRunnerPanels, false);
}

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
      applyInit(message.payload);
      revealScriptRunner();
      break;
    case 'layoutsLoaded':
      applyLayouts(message.payload);
      break;
    case 'scriptsLoaded':
      applyScripts(message.payload);
      break;
    case 'scriptResult':
      setRunning(false);
      renderResult(message.payload);
      break;
    case 'unsupported':
      setRunning(false);
      setStatus(message.message || 'Script runner unsupported.', true);
      runButton.disabled = true;
      break;
    case 'error':
      setRunning(false);
      summary.textContent = '';
      rawResult.textContent = '';
      setStatus(message.message || 'Unknown error.', true);
      break;
    default:
      break;
  }
});

profileSelect.addEventListener('change', () => {
  // The layout the user had chosen. The new connection keeps it when it offers it.
  const chosenLayout = layoutSelect.value;
  // A record of one connection is not a record of another, so the ID goes with the old one.
  forgetRecordId();
  // The layouts of the connection left behind do not apply to the new one, so the box is
  // emptied and filled again when the list of the new one arrives.
  clearLayouts();
  requestLayouts(profileSelect.value, chosenLayout);
  requestScripts(profileSelect.value);
});

layoutSelect.addEventListener('change', () => {
  // The layout the user picked is the one this connection settles on.
  if (profileSelect.value) {
    state.requestedLayoutByProfile.set(profileSelect.value, layoutSelect.value);
  }
  // A record of one layout is not a record of another, so the ID goes with the old one.
  forgetRecordId();
});

recordIdInput.addEventListener('input', () => {
  // The ID belongs to the connection and the layout that are on screen when it is typed. A
  // layout that is not known yet leaves the ID waiting for the one the panel settles on.
  state.recordOwner = recordIdInput.value.trim()
    ? { profileId: profileSelect.value, layout: layoutSelect.value || undefined }
    : undefined;
});

buildParameterButton.addEventListener('click', () => {
  openParameterBuilder();
});

addParameterRowButton.addEventListener('click', () => {
  appendParameterRow();
  renderParameterPreview();
});

applyParameterButton.addEventListener('click', () => {
  applyParameterBuilder();
});

closeParameterBuilderButton.addEventListener('click', () => {
  closeParameterBuilder();
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
    event.preventDefault();
    if (
      event.repeat ||
      !parameterBuilderPanel.classList.contains('hidden') ||
      document.querySelector('dialog[open], details.menu[open]')
    )
      return;
    runButton.click();
  }
});

runButton.addEventListener('click', () => {
  if (state.running) return;
  const payload = collectPayload(true);
  if (!payload) {
    return;
  }

  setRunning(true);
  summary.textContent = '';
  rawResult.textContent = '';
  setStatus('Running script...');
  vscode.postMessage({
    type: 'runScript',
    payload
  });
});

// Every format button under "Copy request" names its format (and, for Save as .http, an editor destination).
document.querySelectorAll('[data-copy-format]').forEach((button) => {
  button.addEventListener('click', () => {
    const payload = collectPayload(false);
    if (!payload) {
      return;
    }

    vscode.postMessage({
      type: 'copyRequest',
      payload: {
        ...payload,
        format: button.dataset.copyFormat,
        destination: button.dataset.copyDestination === 'editor' ? 'editor' : 'clipboard',
        includeAuthHeader: includeAuthCheckbox.checked
      }
    });
  });
});

// The menu closes after a choice, on outside click, and on Escape.
const copyRequestMenu = document.getElementById('copyRequestMenu');
if (copyRequestMenu) {
  copyRequestMenu.addEventListener('click', (event) => {
    if (event.target instanceof HTMLButtonElement && event.target.closest('.menu-items')) {
      copyRequestMenu.open = false;
    }
  });
  window.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('details.menu')) {
      copyRequestMenu.open = false;
    }
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && copyRequestMenu.open) {
      copyRequestMenu.open = false;
      copyRequestMenu.querySelector('summary')?.focus();
    }
  });
}

function applyInit(payload) {
  state.profiles = Array.isArray(payload.profiles) ? payload.profiles : [];
  state.activeProfileId = payload.activeProfileId;
  state.defaults = payload.defaults;
  state.scriptRunnerEnabled = payload.scriptRunnerEnabled !== false;
  state.includeAuthByDefault = payload.includeAuthByDefault === true;
  state.parameterBuilderEnabled = payload.parameterBuilderEnabled !== false;

  includeAuthCheckbox.checked = state.includeAuthByDefault;
  runButton.disabled = !state.scriptRunnerEnabled;
  buildParameterButton.disabled = !state.scriptRunnerEnabled || !state.parameterBuilderEnabled;
  buildParameterButton.classList.toggle('hidden', !state.parameterBuilderEnabled);

  if (!state.parameterBuilderEnabled) {
    closeParameterBuilder();
  }

  // The connection and the layout the panel is about to show.
  const target = resolveTarget();
  // Whether the panel leaves the connection and the layout it shows.
  const moves = panelMoves(target);
  // The record ID that arrives with the panel, or the one the panel holds.
  applyRecordId(moves);

  renderProfiles(target, moves);

  if (state.scriptRunnerEnabled) setStatus('Ready.');
  else
    setStatus(
      'Script Runner is off. To turn it on, enable filemaker.features.scriptRunner.enabled.',
      true
    );
}

/** The connection and the layout the panel is about to show. */
function resolveTarget() {
  let profileId = state.defaults && state.defaults.profileId;
  if (!profileId) {
    profileId = state.activeProfileId || (state.profiles[0] && state.profiles[0].id);
  }

  if (!state.profiles.some((profile) => profile.id === profileId)) {
    profileId = state.profiles[0] && state.profiles[0].id;
  }

  return { profileId, layout: state.defaults && state.defaults.layout };
}

/**
 * Whether the panel leaves the connection and the layout it shows. The record of the one it
 * leaves is not a record of the one it comes to, so it goes with the old one.
 */
function panelMoves(target) {
  if (profileSelect.value !== target.profileId) {
    return true;
  }
  return Boolean(target.layout) && target.layout !== layoutSelect.value;
}

/**
 * The record ID that arrives with the panel, and the one the panel holds. A record ID names one
 * record of one layout on one connection, so the ID in the box only survives an init that names
 * the connection and the layout it was typed for.
 */
function applyRecordId(moves) {
  const defaults = state.defaults;
  const arriving = defaults && typeof defaults.recordId === 'string' ? defaults.recordId : '';

  if (arriving.trim()) {
    // The ID belongs to the connection and the layout the panel names.
    recordIdInput.value = arriving;
    state.recordOwner = { profileId: defaults.profileId, layout: defaults.layout };
    return;
  }

  if (moves || !recordIdInput.value.trim()) {
    // The panel moves to another connection or another layout: the record of the one it leaves
    // is not a record of the one it comes to. Otherwise the ID it holds stays, and the settling
    // drops it when the panel does not settle on the connection and the layout it was typed for.
    forgetRecordId();
  }
}

function renderProfiles(target, moves) {
  if (
    !syncSelectOptions(
      profileSelect,
      state.profiles,
      (profile) => profile.id,
      (profile) => `${profile.name} (${profile.database})`,
      'No profiles configured'
    )
  ) {
    return;
  }

  profileSelect.value = target.profileId;

  if (moves) {
    // The layouts of the connection or the layout left behind do not apply to the one the panel
    // comes to, so the box is emptied and filled again when the new list arrives.
    clearLayouts();
  }

  requestLayouts(target.profileId, target.layout);
  requestScripts(target.profileId);
}

function requestLayouts(profileId, preferredLayout) {
  if (!profileId) {
    return;
  }

  // The layout this connection is asked to settle on, so the list that arrives settles on it
  // too and not on the first layout of the list.
  state.requestedLayoutByProfile.set(profileId, preferredLayout);

  const cached = state.layoutsByProfile.get(profileId);
  if (cached) {
    renderLayouts(cached, preferredLayout);
    return;
  }

  setStatus('Loading layouts...');
  vscode.postMessage({
    type: 'loadLayouts',
    profileId
  });
}

function requestScripts(profileId) {
  if (!profileId) {
    return;
  }

  const cached = state.scriptsByProfile.get(profileId);
  if (cached && cached.length > 0) {
    renderScripts(cached);
    return;
  }

  // The names of the profile left behind must not stay under the box: they belong to another
  // server, and picking one would run that name against the profile that is selected.
  renderScripts([]);
  vscode.postMessage({ type: 'loadScripts', profileId });
}

function applyScripts(payload) {
  if (!payload || typeof payload.profileId !== 'string' || !Array.isArray(payload.scripts)) {
    return;
  }

  // Only a name is a name: anything else in the list is not a script.
  const scripts = payload.scripts.filter((script) => typeof script === 'string');
  state.scriptsByProfile.set(payload.profileId, scripts);

  if (profileSelect.value !== payload.profileId) {
    return;
  }

  renderScripts(scripts);
}

function renderScripts(scripts) {
  if (!scriptNameList) {
    return;
  }

  // The list only suggests names; the name that runs is the one in the box, exactly as typed.
  // The options are added one by one: a file with tens of thousands of scripts must not
  // overflow the call that replaces them.
  const options = document.createDocumentFragment();
  for (const script of scripts) {
    const option = document.createElement('option');
    option.value = script;
    options.appendChild(option);
  }
  scriptNameList.replaceChildren(options);
}

function applyLayouts(payload) {
  if (!payload || typeof payload.profileId !== 'string' || !Array.isArray(payload.layouts)) {
    return;
  }

  state.layoutsByProfile.set(payload.profileId, payload.layouts);

  if (profileSelect.value === payload.profileId) {
    // The layout the panel asked for: the one it names, or the one it asked this connection for.
    const preferred =
      (state.defaults && state.defaults.layout) ||
      state.requestedLayoutByProfile.get(payload.profileId);
    renderLayouts(payload.layouts, preferred);
    state.defaults = undefined;
  }
}

function renderLayouts(layouts, preferredLayout) {
  // The layout the panel showed before the list was replaced, so the panel can stay on it.
  const previous = layoutSelect.value;
  const list = Array.isArray(layouts) ? layouts : [];

  if (
    !syncSelectOptions(
      layoutSelect,
      list,
      (layout) => layout,
      (layout) => layout,
      'No layouts available'
    )
  ) {
    return;
  }

  // The layout the panel settles on: the one the panel names, the one it showed, or the first.
  const target =
    preferredLayout && list.includes(preferredLayout)
      ? preferredLayout
      : list.includes(previous)
        ? previous
        : list[0];
  setLayout(target);
}

/**
 * The layout the run is about, and the record ID that belongs to it. A record ID names one
 * record of one layout on one connection, so an ID that was typed for another layout is
 * dropped rather than pointing at a different record.
 */
function setLayout(layout) {
  layoutSelect.value = layout;
  settleRecordContext();
}

/**
 * The record ID in the box belongs to one connection and one layout. When the panel settles on
 * another one, the ID is dropped, so a run never names a record of a layout the user did not
 * choose. An ID whose layout was not known yet - typed before the layout list arrived - belongs
 * to the layout the panel settles on, so it is not lost on the way.
 */
function settleRecordContext() {
  const owner = state.recordOwner;
  if (!owner) {
    return;
  }

  const profileId = profileSelect.value;
  const layout = layoutSelect.value;

  if (!profileId || !layout) {
    // There is nothing to bind to yet: the ID waits for the panel to settle.
    return;
  }

  if (owner.profileId !== profileId || (owner.layout !== undefined && owner.layout !== layout)) {
    // A record of another connection or another layout is not a record of this one.
    forgetRecordId();
    return;
  }

  if (owner.layout === undefined) {
    // The ID was typed before its layout was known: it belongs to the layout the panel settles
    // on.
    state.recordOwner = { profileId, layout };
  }
}

/** The record ID belongs to the layout and connection it was typed for, so it goes with them. */
function forgetRecordId() {
  recordIdInput.value = '';
  state.recordOwner = undefined;
}

/** The layouts of the connection left behind do not apply, so the box is emptied. */
function clearLayouts() {
  syncSelectOptions(
    layoutSelect,
    [],
    (layout) => layout,
    (layout) => layout,
    'No layouts available'
  );
}

/**
 * The record ID a run may carry. A record ID names one record of one layout on one connection,
 * so it is sent only while it still belongs to the layout and the connection the run is about.
 */
function recordIdForRun() {
  const owner = state.recordOwner;
  if (!owner) {
    return '';
  }

  if (owner.profileId !== profileSelect.value || owner.layout !== layoutSelect.value) {
    return '';
  }

  return recordIdInput.value.trim();
}

/**
 * The values a run or a copy needs. A copy carries no deadline, so a value left in the timeout
 * box does not stop it.
 */
function collectPayload(needsTimeout) {
  const profileId = profileSelect.value;
  const layout = layoutSelect.value;
  const scriptName = scriptNameInput.value; // exactly as typed: a space can be part of a script name

  if (!profileId) {
    setStatus('Select a profile.', true);
    return undefined;
  }

  if (!layout) {
    setStatus('Select a layout.', true);
    return undefined;
  }

  if (!scriptName) {
    setStatus('Enter a script name.', true);
    return undefined;
  }

  if (scriptName === '.' || scriptName === '..' || layout === '.' || layout === '..') {
    // A web address treats these as folder references, so the request would be a different one.
    setStatus(
      'A script or layout named "." or ".." cannot be used in a request. Rename it in FileMaker.',
      true
    );
    return undefined;
  }

  const timeoutSeconds = needsTimeout ? readTimeoutSeconds() : undefined;
  if (timeoutSeconds === null) {
    setStatus('The timeout must be a whole number of seconds between 1 and 600.', true);
    return undefined;
  }

  return {
    profileId,
    layout,
    recordId: recordIdForRun(),
    scriptName,
    scriptParam: scriptParamInput.value,
    // A request with no deadline of its own carries no deadline at all.
    ...(timeoutSeconds === undefined ? {} : { timeoutSeconds })
  };
}

/**
 * The timeout the user asked for, in seconds: undefined when the field is empty, so the run keeps
 * the shared request timeout, and null when the field holds a value the run cannot use.
 */
function readTimeoutSeconds() {
  const raw = timeoutSecondsInput.value.trim();
  if (raw === '') return undefined;
  const seconds = Number(raw);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) return null;
  return seconds;
}

function openParameterBuilder() {
  if (!state.parameterBuilderEnabled) {
    return;
  }

  parameterRows.replaceChildren();
  createRowsFromExistingParameter(scriptParamInput.value).forEach((row) => {
    appendParameterRow(row);
  });

  parameterBuilderPanel.classList.remove('hidden');
  buildParameterButton.setAttribute('aria-expanded', 'true');
  renderParameterPreview();

  const firstKeyInput = parameterRows.querySelector('[data-field="key"]');
  if (firstKeyInput) {
    firstKeyInput.focus();
  }
}

function closeParameterBuilder() {
  parameterBuilderPanel.classList.add('hidden');
  buildParameterButton.setAttribute('aria-expanded', 'false');
}

function appendParameterRow(row = createEmptyParameterRow()) {
  const rowId = `parameterBuilderRow${parameterRowCounter}`;
  parameterRowCounter += 1;

  const rowElement = document.createElement('div');
  rowElement.className = 'builder-row';

  const keyInput = document.createElement('input');
  keyInput.id = `${rowId}Key`;
  keyInput.type = 'text';
  keyInput.placeholder = 'key';
  keyInput.value = row.key;
  keyInput.dataset.field = 'key';
  keyInput.addEventListener('input', renderParameterPreview);

  const typeSelect = document.createElement('select');
  typeSelect.id = `${rowId}Type`;
  typeSelect.dataset.field = 'type';
  PARAMETER_VALUE_TYPES.forEach((type) => {
    const option = document.createElement('option');
    option.value = type;
    option.textContent = getParameterTypeLabel(type);
    typeSelect.appendChild(option);
  });
  typeSelect.value = normalizeParameterType(row.type);

  const keyField = createBuilderField('Key', keyInput);
  const typeField = createBuilderField('Type', typeSelect);
  const valueField = document.createElement('div');
  valueField.className = 'builder-field builder-value-field';

  renderBuilderValueControl(valueField, rowId, typeSelect.value, row.value);

  typeSelect.addEventListener('change', () => {
    const existingValue = rowElement.querySelector('[data-field="value"]');
    renderBuilderValueControl(
      valueField,
      rowId,
      typeSelect.value,
      existingValue ? existingValue.value : ''
    );
    renderParameterPreview();
  });

  const removeButton = document.createElement('button');
  removeButton.type = 'button';
  removeButton.textContent = 'Remove';
  removeButton.className = 'secondary builder-remove-button';
  removeButton.addEventListener('click', () => {
    rowElement.remove();

    if (!parameterRows.querySelector('.builder-row')) {
      appendParameterRow();
    }

    renderParameterPreview();
  });

  rowElement.append(keyField, typeField, valueField, removeButton);
  parameterRows.appendChild(rowElement);
}

function createBuilderField(labelText, control) {
  const field = document.createElement('div');
  field.className = 'builder-field';

  const label = document.createElement('label');
  label.textContent = labelText;
  label.htmlFor = control.id;

  field.append(label, control);
  return field;
}

function renderBuilderValueControl(field, rowId, type, value) {
  const label = document.createElement('label');
  label.textContent = 'Value';
  label.htmlFor = `${rowId}Value`;

  const normalizedType = normalizeParameterType(type);
  let control;

  if (normalizedType === 'bool') {
    control = document.createElement('select');
    const trueOption = document.createElement('option');
    trueOption.value = 'true';
    trueOption.textContent = 'true';
    const falseOption = document.createElement('option');
    falseOption.value = 'false';
    falseOption.textContent = 'false';
    control.append(trueOption, falseOption);
    control.value = value === 'false' ? 'false' : 'true';
    control.addEventListener('change', renderParameterPreview);
  } else if (normalizedType === 'number') {
    control = document.createElement('input');
    control.type = 'number';
    control.step = 'any';
    control.inputMode = 'decimal';
    control.value = value;
    control.addEventListener('input', renderParameterPreview);
  } else {
    control = document.createElement('textarea');
    control.rows = normalizedType === 'json' ? 4 : 1;
    control.value = value;
    control.addEventListener('input', renderParameterPreview);
  }

  control.id = `${rowId}Value`;
  control.dataset.field = 'value';
  control.className = normalizedType === 'json' ? 'builder-json-value fm-code' : '';
  field.replaceChildren(label, control);
}

function renderParameterPreview() {
  const result = buildParameterJson(collectParameterBuilderRows());
  parameterPreview.textContent = result.json || '';
  parameterBuilderStatus.textContent = result.error || '';
  parameterBuilderStatus.classList.toggle('error', Boolean(result.error));
  applyParameterButton.disabled = Boolean(result.error);
}

function applyParameterBuilder() {
  const result = buildParameterJson(collectParameterBuilderRows());

  if (result.error) {
    renderParameterPreview();
    return;
  }

  scriptParamInput.value = result.json;
  closeParameterBuilder();
  setStatus('Parameter JSON generated.');
}

function collectParameterBuilderRows() {
  return Array.from(parameterRows.querySelectorAll('.builder-row')).map((row) => {
    const keyInput = row.querySelector('[data-field="key"]');
    const typeSelect = row.querySelector('[data-field="type"]');
    const valueInput = row.querySelector('[data-field="value"]');

    return {
      key: keyInput ? keyInput.value : '',
      type: typeSelect ? typeSelect.value : 'string',
      value: valueInput ? valueInput.value : ''
    };
  });
}

function createRowsFromExistingParameter(parameter) {
  const trimmed = typeof parameter === 'string' ? parameter.trim() : '';
  if (!trimmed) {
    return [createEmptyParameterRow()];
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [createEmptyParameterRow()];
    }

    const rows = Object.entries(parsed).map(([key, value]) => ({
      key,
      ...inferParameterRowValue(value)
    }));

    return rows.length > 0 ? rows : [createEmptyParameterRow()];
  } catch {
    return [createEmptyParameterRow()];
  }
}

function createEmptyParameterRow() {
  return {
    key: '',
    type: 'string',
    value: ''
  };
}

function inferParameterRowValue(value) {
  if (typeof value === 'string') {
    return {
      type: 'string',
      value
    };
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return {
      type: 'number',
      value: String(value)
    };
  }

  if (typeof value === 'boolean') {
    return {
      type: 'bool',
      value: value ? 'true' : 'false'
    };
  }

  return {
    type: 'json',
    value: JSON.stringify(value, null, 2)
  };
}

function buildParameterJson(rows) {
  const output = Object.create(null);
  const seenKeys = new Set();

  for (const [index, row] of rows.entries()) {
    const key = typeof row.key === 'string' ? row.key.trim() : '';
    const type = normalizeParameterType(row.type);
    const value = typeof row.value === 'string' ? row.value : '';
    const isEmptyRow = key === '' && type === 'string' && value === '';

    if (isEmptyRow) {
      continue;
    }

    if (!key) {
      return {
        json: '',
        error: `Row ${index + 1}: key is required.`
      };
    }

    if (seenKeys.has(key)) {
      return {
        json: '',
        error: `Row ${index + 1}: key "${key}" is duplicated.`
      };
    }

    const parsed = parseParameterValue(type, value, index);
    if (parsed.error) {
      return {
        json: '',
        error: parsed.error
      };
    }

    seenKeys.add(key);
    output[key] = parsed.value;
  }

  return {
    json: JSON.stringify(output, null, 2),
    error: ''
  };
}

function parseParameterValue(type, value, index) {
  if (type === 'string') {
    return {
      value,
      error: ''
    };
  }

  if (type === 'number') {
    const trimmed = value.trim();
    const parsed = Number(trimmed);

    if (!trimmed || !Number.isFinite(parsed)) {
      return {
        value: undefined,
        error: `Row ${index + 1}: enter a valid number.`
      };
    }

    return {
      value: parsed,
      error: ''
    };
  }

  if (type === 'bool') {
    return {
      value: value === 'true',
      error: ''
    };
  }

  try {
    return {
      value: JSON.parse(value.trim()),
      error: ''
    };
  } catch {
    return {
      value: undefined,
      error: `Row ${index + 1}: enter valid JSON.`
    };
  }
}

function normalizeParameterType(type) {
  return PARAMETER_VALUE_TYPES.includes(type) ? type : 'string';
}

function getParameterTypeLabel(type) {
  switch (type) {
    case 'number':
      return 'Number';
    case 'bool':
      return 'Boolean';
    case 'json':
      return 'JSON';
    case 'string':
    default:
      return 'String';
  }
}

function createLoadingSkeleton(widths) {
  const skeleton = document.createElement('div');
  skeleton.className = 'loading-skeleton';

  widths.forEach((width) => {
    const line = document.createElement('div');
    line.className = `skeleton-line ${width}`;
    skeleton.appendChild(line);
  });

  return skeleton;
}

function syncSelectOptions(select, items, getValue, getLabel, emptyLabel) {
  if (!Array.isArray(items) || items.length === 0) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = emptyLabel;
    select.replaceChildren(option);
    return false;
  }

  const existingOptions = new Map(
    Array.from(select.options).map((option) => [option.value, option])
  );

  items.forEach((item, index) => {
    const value = getValue(item);
    const label = getLabel(item);
    let option = existingOptions.get(value);

    if (!option) {
      option = document.createElement('option');
      option.value = value;
    }

    option.textContent = label;
    option.title = label; // the full text, since a long name is clipped in the list

    if (select.children[index] !== option) {
      select.insertBefore(option, select.children[index] || null);
    }

    existingOptions.delete(value);
  });

  existingOptions.forEach((option) => option.remove());
  return true;
}

function setElementsVisible(elements, isVisible) {
  elements.forEach((element) => {
    element.style.display = isVisible ? '' : 'none';
  });

  scriptRunnerSkeleton.classList.toggle('hidden', isVisible);
}

function revealScriptRunner() {
  if (scriptRunnerReady) {
    return;
  }

  scriptRunnerReady = true;
  setElementsVisible(scriptRunnerPanels, true);
}

function renderResult(payload) {
  const result = payload && payload.result ? payload.result : {};
  const response = result.response && typeof result.response === 'object' ? result.response : {};
  const messages = Array.isArray(result.messages) ? result.messages : [];

  const scriptErrors = payload && Array.isArray(payload.scriptErrors) ? payload.scriptErrors : [];
  const rawError = response.scriptError;
  const scriptError =
    rawError === undefined ||
    rawError === null ||
    String(rawError).trim() === '' ||
    String(rawError) === '0'
      ? undefined
      : String(rawError);
  const rawScriptResult = response.scriptResult;
  const scriptResult =
    rawScriptResult === undefined || rawScriptResult === null || String(rawScriptResult) === ''
      ? undefined
      : String(rawScriptResult);
  const failed = scriptErrors.length > 0 || scriptError !== undefined;

  if (failed) {
    // The request worked, the script did not: say so in the headline, with the error code and its meaning.
    summary.textContent = `Script reported an error: ${payload.scriptErrorText || scriptError || scriptErrors.map((item) => item.code).join(', ')}${scriptResult !== undefined ? ` · Result: ${scriptResult}` : ''}`;
  } else {
    summary.textContent = [
      scriptResult !== undefined
        ? `Script result: ${scriptResult}`
        : 'Script completed with no result.',
      messages.length
        ? `Messages: ${messages.map((item) => `${item.code}:${item.message}`).join(' | ')}`
        : ''
    ]
      .filter(Boolean)
      .join(' · ');
  }
  summary.classList.toggle('error', failed);

  // What FileMaker answered about the script, not the request that carried it.
  rawResult.textContent = JSON.stringify(
    { scriptResult: rawScriptResult, scriptError: rawError, messages },
    null,
    2
  );
  setStatus(
    failed ? 'Script ran, but it reported an error.' : 'Script execution completed.',
    failed
  );
}

function setStatus(message, isError = false) {
  status.textContent = message;
  status.classList.toggle('error', isError);
}

vscode.postMessage({ type: 'ready' });

function setRunning(running) {
  state.running = running;
  runButton.disabled = running || !state.scriptRunnerEnabled;
}
