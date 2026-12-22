(() => {
  const vscode = acquireVsCodeApi();
  const status = document.getElementById('status');
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  const source = document.getElementById('workspace-source');
  const limitInput = document.getElementById('browse-limit');
  let offset = 1;
  let limit = Number(limitInput.value) || 20;
  let foundCount = 0;

  function selectTab(id, focus) {
    for (const tab of tabs) {
      const selected = tab.dataset.tab === id;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      document.getElementById(`panel-${tab.dataset.tab}`).hidden = !selected;
      if (selected && focus) tab.focus();
    }
  }
  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab.dataset.tab, false));
    tab.addEventListener('keydown', (event) => {
      const index = tabs.indexOf(tab);
      const next =
        event.key === 'ArrowRight'
          ? (index + 1) % tabs.length
          : event.key === 'ArrowLeft'
            ? (index - 1 + tabs.length) % tabs.length
            : event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabs.length - 1
                : undefined;
      if (next === undefined) return;
      event.preventDefault();
      selectTab(tabs[next].dataset.tab, true);
    });
  }

  function say(text, error) {
    status.textContent = text;
    status.className = error ? 'status error' : 'status';
    if (error) status.focus();
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function renderFields(payload) {
    document.getElementById('fields-loading').hidden = true;
    const list = document.getElementById('fields-list');
    list.replaceChildren(
      ...payload.fields.map((field) => {
        const item = element('li');
        item.append(element('code', field.name));
        const detail = [
          field.type,
          field.kind,
          field.global ? 'global' : '',
          (field.options || []).length ? `${field.options.length} values` : ''
        ]
          .filter(Boolean)
          .join(' · ');
        if (detail) item.append(document.createTextNode(` ${detail}`));
        return item;
      })
    );
    if (!payload.fields.length) list.append(element('li', 'This layout has no fields.'));
    const portals = document.getElementById('portals-block');
    portals.hidden = !payload.portals.length;
    document
      .getElementById('portals-list')
      .replaceChildren(
        ...payload.portals.map((portal) =>
          element('li', `${portal.name}: ${portal.fields.join(', ') || '(no fields)'}`)
        )
      );
    const valueLists = document.getElementById('value-lists-block');
    valueLists.hidden = !payload.valueLists.length;
    document
      .getElementById('value-lists-list')
      .replaceChildren(
        ...payload.valueLists.map((list) =>
          element('li', `${list.name}: ${list.values.join(', ')}`)
        )
      );
  }

  function cell(value) {
    if (value === null || value === undefined) return '';
    return typeof value === 'string' ? value : JSON.stringify(value);
  }

  function renderRecords(payload) {
    offset = payload.offset;
    limit = payload.limit;
    foundCount = payload.foundCount;
    const columns = [];
    const seen = new Set();
    for (const record of payload.records) {
      for (const name of Object.keys(record.fields)) {
        if (seen.has(name)) continue;
        seen.add(name);
        columns.push(name);
      }
    }
    const table = element('table');
    const head = element('tr');
    head.append(element('th', 'Record ID'), ...columns.map((name) => element('th', name)));
    const headSection = document.createElement('thead');
    headSection.append(head);
    const body = document.createElement('tbody');
    for (const record of payload.records) {
      const row = element('tr');
      row.append(element('td', record.recordId));
      for (const name of columns) row.append(element('td', cell(record.fields[name])));
      body.append(row);
    }
    table.replaceChildren(headSection, body);
    document.getElementById('browse-table').replaceChildren(table);
    document.getElementById('browse-summary').textContent = payload.records.length
      ? `Records ${offset}–${offset + payload.records.length - 1} of ${foundCount}.`
      : 'No records were returned.';
    document.getElementById('browse-prev').disabled = offset <= 1;
    document.getElementById('browse-next').disabled = offset + payload.records.length > foundCount;
  }

  function requestBrowse(nextOffset) {
    say('Reading records…', false);
    vscode.postMessage({ type: 'browse', offset: nextOffset ?? offset, limit });
  }

  document.getElementById('browse-run').addEventListener('click', () => {
    limit = Math.min(100, Math.max(1, Number(limitInput.value) || 20));
    limitInput.value = String(limit);
    requestBrowse(1);
  });
  document
    .getElementById('browse-prev')
    .addEventListener('click', () => requestBrowse(Math.max(1, offset - limit)));
  document
    .getElementById('browse-next')
    .addEventListener('click', () => requestBrowse(offset + limit));
  document
    .getElementById('open-find')
    .addEventListener('click', () => vscode.postMessage({ type: 'openFind' }));
  document
    .getElementById('open-scripts')
    .addEventListener('click', () => vscode.postMessage({ type: 'openScripts' }));

  function resetLayoutViews() {
    // A layout switch starts over: nothing of the previous layout stays on screen.
    const loading = document.getElementById('fields-loading');
    loading.hidden = false;
    loading.textContent = 'Reading the layout’s fields…';
    document.getElementById('fields-list').replaceChildren();
    document.getElementById('portals-block').hidden = true;
    document.getElementById('portals-list').replaceChildren();
    document.getElementById('value-lists-block').hidden = true;
    document.getElementById('value-lists-list').replaceChildren();
    document.getElementById('browse-table').replaceChildren();
    document.getElementById('browse-summary').textContent = '';
    document.getElementById('browse-prev').disabled = true;
    document.getElementById('browse-next').disabled = true;
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'init') {
      resetLayoutViews();
      say('', false);
      source.textContent = `${message.payload.profileName} · ${message.payload.layout}`;
      limitInput.value = String(message.payload.limit);
      limit = message.payload.limit;
      offset = message.payload.offset;
      selectTab(message.payload.tab, false);
    } else if (message.type === 'fields') {
      renderFields(message.payload);
    } else if (message.type === 'fieldsError') {
      const loading = document.getElementById('fields-loading');
      loading.hidden = false;
      loading.textContent = message.message;
      document.getElementById('fields-list').replaceChildren();
      document.getElementById('portals-block').hidden = true;
      document.getElementById('value-lists-block').hidden = true;
    } else if (message.type === 'records') {
      renderRecords(message.payload);
      say('', false);
    } else if (message.type === 'busy') {
      say(message.message, false);
    } else if (message.type === 'error') {
      say(message.message, true);
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
