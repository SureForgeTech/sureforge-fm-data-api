(function () {
  // @ts-ignore provided by VS Code
  const vscode = acquireVsCodeApi();
  /** @returns {any} */
  const el = (id) => document.getElementById(id);
  const show = (id, visible) => el(id).classList.toggle('hidden', !visible);
  let templates = [];
  let connections = [];
  let chosen;
  let required = [];
  let blocked = [];
  /** The question that holds a customer's own address, when the template has customer sign-in. */
  let customerEmail;
  // The layout the matches on the page were made for.
  let matchedLayout = '';
  let preferred;
  /** A connection the user asked for outside this page. */
  let asked;

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function status(text, isProblem) {
    el('status').textContent = text;
    el('status').classList.toggle('error', Boolean(isProblem));
  }

  /** A small drawing of the form, so the cards are told apart at a glance. */
  function preview(template) {
    const box = make('span', 'preview');
    box.setAttribute('aria-hidden', 'true');
    box.style.setProperty('--template-accent', template.accent);
    box.append(make('span', 'preview-title', template.label));
    const sheet = make('span', 'preview-sheet');
    for (const question of template.questions) {
      sheet.append(make('span', 'preview-label', question), make('span', 'preview-input'));
    }
    sheet.append(make('span', 'preview-button', template.button));
    box.append(sheet);
    return box;
  }

  function renderCards() {
    el('cards').replaceChildren(
      ...templates.map((template) => {
        const card = make('button', 'card');
        card.type = 'button';
        card.dataset.template = template.id;
        const features = make('span', 'features');
        for (const feature of template.features) features.append(make('span', 'feature', feature));
        card.append(
          preview(template),
          make('span', 'card-title', template.label),
          make('span', 'card-text', template.description),
          features
        );
        if (template.saved) card.append(make('span', 'saved', 'Saved in this project'));
        card.addEventListener('click', () => choose(template));
        return card;
      })
    );
  }

  function choose(template) {
    chosen = template;
    el('setupTitle').textContent = template.label;
    el('setupText').textContent = template.description;
    show('choose', false);
    show('setup', true);
    renderSetup();
    window.scrollTo(0, 0);
    el('setupTitle').focus();
  }

  function showSaved() {
    show('savedNote', chosen.saved);
    // With a saved form the sample button would only open that form.
    show('sampleRow', !chosen.saved);
  }

  /** List the connections by their current names, with the same one still picked. */
  function fillConnections() {
    const select = el('connection');
    const before = select.value;
    select.replaceChildren(
      ...connections.map((item) => new Option(`${item.name} (${item.database})`, item.id))
    );
    if (connections.some((item) => item.id === before)) select.value = before;
    return before;
  }

  function renderSetup(added) {
    status('');
    showSaved();
    show('noConnection', !connections.length);
    show('mapping', connections.length > 0);
    show('matchForm', false);
    if (!connections.length) return;
    const before = fillConnections();
    const wanted = [asked, added, before, preferred].find((id) =>
      connections.some((item) => item.id === id)
    );
    asked = undefined;
    if (wanted) el('connection').value = wanted;
    loadLayouts();
  }

  function loadLayouts() {
    show('matchForm', false);
    show('retryLayouts', false);
    el('layout').disabled = true;
    el('layout').replaceChildren(new Option('Reading your layouts…', ''));
    status('Reading your layouts…');
    vscode.postMessage({ type: 'layouts', profileId: el('connection').value });
  }

  function rowsWithFields() {
    return [...el('questions').querySelectorAll('select')];
  }

  /** Say what still needs attention: a field used twice, or a form with nothing in it. */
  function check() {
    const selects = rowsWithFields();
    const used = selects.map((select) => select.value).filter(Boolean);
    const twice = used.find((name, index) => used.indexOf(name) !== index);
    for (const select of selects) {
      select.setAttribute('aria-invalid', String(Boolean(twice) && select.value === twice));
    }
    const missing = required.filter((name) => !used.includes(name));
    el('requiredText').textContent = [
      missing.length
        ? `FileMaker also requires ${missing.join(', ')}, so the form will ask for ${missing.length === 1 ? 'it' : 'them'} too.`
        : '',
      blocked.length
        ? `FileMaker also requires ${blocked.join(', ')}, which a form cannot fill in. It will refuse new records until you change that in FileMaker.`
        : ''
    ]
      .filter(Boolean)
      .join(' ');
    const seen = selects
      .filter((select) => select.dataset.public === 'yes' && select.value)
      .map((select) => select.value);
    // Record pages start from a list, so without a question in it there are none.
    const listed = selects.filter((select) => select.dataset.listed === 'yes');
    const pages = listed.some((select) => select.value);
    show('publicRow', pages && !customerEmail);
    if (!pages) el('publicRecords').checked = false;
    show('customerRow', Boolean(customerEmail));
    const address = selects.find((select) => select.dataset.question === customerEmail)?.value;
    const missingList = `Choose a field for at least one of ${listed.map((select) => select.labels[0].textContent).join(', ')} to let customers sign in. Without it, there is no list of records for them to see.`;
    el('customerRow').textContent = address
      ? !pages
        ? missingList
        : `Customers sign in with a code sent to their email. Each one sees only the records where ${address} is their address, including the ones already on this layout. To publish, download the ZIP and set up email on your host.`
      : 'Choose a field for the email address to let customers sign in. Without it, only signed-in staff can see records.';
    el('publicText').textContent = el('publicRecords').checked
      ? `Anyone with the address can read ${seen.join(', ')} for every record on this layout, including the ones already there.`
      : 'Only signed-in staff can see records. You can change this later in the form editor.';
    el('createBtn').disabled = Boolean(twice) || !used.length;
    status(
      twice
        ? `Two questions use "${twice}". Choose a different field for one of them.`
        : used.length
          ? ''
          : 'Choose a field for at least one question.',
      Boolean(twice)
    );
  }

  function renderMatches(message) {
    matchedLayout = message.layout;
    required = message.required;
    blocked = message.blocked ?? [];
    customerEmail = message.customerEmail;
    el('publicRecords').checked = false;
    const matched = message.questions.filter((question) => question.suggestion).length;
    el('matchText').textContent = matched
      ? `We found a field for ${matched} of ${message.questions.length} questions. Change any that look wrong. Questions without a field are left out.`
      : 'We could not tell which fields fit. Choose a field for each question you want to ask.';
    el('questions').replaceChildren(
      ...message.questions.map((question, index) => {
        const row = make('div', 'question');
        const label = make('label', '', question.label);
        label.htmlFor = `question-${index}`;
        const select = document.createElement('select');
        select.id = `question-${index}`;
        select.dataset.question = question.id;
        if (question.public) select.dataset.public = 'yes';
        if (question.listed) select.dataset.listed = 'yes';
        // A signature is a picture, so only a container field can hold it.
        const choices = question.signature ? message.containers : message.fields;
        select.append(
          new Option(
            choices.length
              ? 'Leave this question out'
              : 'Left out: no container field on this layout',
            ''
          ),
          ...choices.map(
            (field) =>
              new Option(
                field.type === 'text' ? field.name : `${field.name} (${field.type})`,
                field.name
              )
          )
        );
        select.value = question.suggestion ?? '';
        select.addEventListener('change', check);
        row.append(label, select);
        return row;
      })
    );
    show('matchForm', true);
    check();
  }

  el('backBtn').addEventListener('click', () => {
    const id = chosen?.id;
    chosen = undefined;
    show('setup', false);
    show('choose', true);
    el('cards').querySelector(`[data-template="${id}"]`)?.focus();
  });
  el('connectBtn').addEventListener('click', () => vscode.postMessage({ type: 'connect' }));
  el('openBtn').addEventListener('click', () =>
    vscode.postMessage({ type: 'open', template: chosen.id })
  );
  el('sampleBtn').addEventListener('click', () =>
    vscode.postMessage({ type: 'sample', template: chosen.id })
  );
  el('connection').addEventListener('change', loadLayouts);
  el('retryLayouts').addEventListener('click', loadLayouts);
  el('layout').addEventListener('change', () => {
    show('matchForm', false);
    if (!el('layout').value) return;
    status('Reading the fields…');
    vscode.postMessage({ type: 'match', template: chosen.id, layout: el('layout').value });
  });
  el('publicRecords').addEventListener('change', check);
  el('matchForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const matches = {};
    for (const select of rowsWithFields()) {
      if (select.value) matches[select.dataset.question] = select.value;
    }
    vscode.postMessage({
      type: 'create',
      template: chosen.id,
      layout: matchedLayout,
      matches,
      publicRecords: !el('publicRow').classList.contains('hidden') && el('publicRecords').checked
    });
  });

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || typeof message !== 'object') return;
    switch (message.type) {
      case 'templates': {
        const connectionsChanged =
          JSON.stringify(connections) !== JSON.stringify(message.connections);
        // Drawing the cards again would lose a click or the keyboard's place in them.
        const templatesChanged = JSON.stringify(templates) !== JSON.stringify(message.templates);
        // A connection made from this page is the one to go on with.
        const added = connections.length
          ? message.connections.find((item) => !connections.some(({ id }) => id === item.id))
          : undefined;
        // The matches belong to the picked connection. A new name, or a change to another
        // connection, leaves them as they are.
        const picked = el('connection').value;
        const targetIn = (list) => list.find((item) => item.id === picked)?.target;
        const pickedChanged =
          !targetIn(message.connections) || targetIn(connections) !== targetIn(message.connections);
        templates = message.templates;
        connections = message.connections;
        preferred = message.profileId;
        asked = message.select ?? asked;
        if (templatesChanged) renderCards();
        if (chosen) {
          // Coming back to the page keeps the matches being worked on.
          chosen = templates.find((template) => template.id === chosen.id) ?? chosen;
          showSaved();
          const another = asked && asked !== picked;
          if (another || added || (connectionsChanged && pickedChanged)) renderSetup(added?.id);
          else if (connectionsChanged) fillConnections();
          // Done with it: a connection picked on the page later must stay.
          asked = undefined;
        }
        break;
      }
      case 'layouts': {
        if (!chosen || message.profileId !== el('connection').value) break;
        el('layout').replaceChildren(
          new Option(message.layouts.length ? 'Choose a layout' : 'No layouts to show', ''),
          ...message.layouts.map((name) => new Option(name, name))
        );
        el('layout').disabled = !message.layouts.length;
        show('retryLayouts', !message.layouts.length);
        status(
          message.layouts.length
            ? ''
            : 'This account cannot see any layouts. Check its privilege set in FileMaker.',
          !message.layouts.length
        );
        break;
      }
      case 'matches':
        if (chosen?.id === message.template && el('layout').value === message.layout) {
          renderMatches(message);
        }
        break;
      case 'problem':
        if (el('layout').disabled) {
          el('layout').replaceChildren(new Option('No layouts yet', ''));
          show('retryLayouts', true);
        }
        status(message.text, true);
        break;
    }
  });
  window.addEventListener('focus', () => vscode.postMessage({ type: 'ready' }));
  vscode.postMessage({ type: 'ready' });
})();
