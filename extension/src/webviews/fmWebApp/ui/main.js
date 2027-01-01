(() => {
  const vscode = acquireVsCodeApi();
  const model = JSON.parse(document.getElementById('app-model').textContent);
  const form = document.getElementById('app-form');
  const status = document.getElementById('status');
  const pagesHost = document.getElementById('pages');
  let busy = false;
  let dirty = model.initiallyUnsaved === true;
  // Settings that apply to one input type live in [data-kinds] containers. A container for other
  // types is hidden and its controls are disabled, so a setting that does not apply cannot take
  // focus; its value stays for as long as the type is not switched away and back.
  function applyKindVisibility(row) {
    const kind = row.querySelector('.kind').value;
    row.querySelectorAll('[data-kinds]').forEach((group) => {
      group.hidden = !group.dataset.kinds.split(' ').includes(kind);
    });
  }
  function updateFields() {
    document.querySelectorAll('.app-field').forEach((row) => {
      const included = row.querySelector('.include').checked;
      applyKindVisibility(row);
      row.querySelectorAll('input:not(.include), select, textarea').forEach((control) => {
        const group = control.closest('[data-kinds]');
        control.disabled = !included || Boolean(group && group.hidden);
      });
    });
    document.querySelectorAll('.app-related').forEach((row) => {
      const included = row.querySelector('.include-related').checked;
      row.querySelectorAll('input:not(.include-related), select, textarea').forEach((control) => {
        control.disabled = !included;
      });
    });
  }
  function syncCustomerEmailFields() {
    const entries = Array.from(document.querySelectorAll('.app-field'))
      .filter(
        (row) =>
          row.querySelector('.include').checked && row.querySelector('.kind').value === 'email'
      )
      .map((row) => [
        model.fields[Number(row.dataset.field)].id,
        row.querySelector('.field-label').value
      ]);
    syncOptions(document.getElementById('customer-email-field'), [
      ['', '(choose an email field)'],
      ...entries
    ]);
  }
  function pageList() {
    return Array.from(pagesHost.querySelectorAll('.app-page')).map((block) => ({
      id: block.dataset.pageId,
      title: block.querySelector('.page-title').value,
      branch: readBranch(block)
    }));
  }
  // The jump saved on a page, read back from its controls. An empty input means no jump.
  function readBranch(block) {
    const fieldId = block.querySelector('.branch-field').value;
    if (!fieldId) return undefined;
    return {
      fieldId,
      equals: block.querySelector('.branch-choice').value,
      targetPageId: block.querySelector('.branch-target').value
    };
  }
  // Replace a select's options with the given entries, keeping the current selection. A
  // selection the latest edit broke stays visible as unavailable, so saving reports the
  // broken rule instead of quietly dropping it. The DOM is only touched when the option set
  // actually changed, so a change elsewhere never steals focus from the control in use.
  function syncOptions(select, entries) {
    const current = Array.from(select.options).map((option) => [option.value, option.textContent]);
    const selected = select.value;
    if (selected && !entries.some(([value]) => value === selected)) {
      const previous = current.find(([value]) => value === selected);
      entries = [
        ...entries,
        [
          selected,
          `${previous ? previous[1].replace(/ \(unavailable now\)$/, '') : selected} (unavailable now)`
        ]
      ];
    }
    const same =
      current.length === entries.length &&
      current.every(
        ([value, text], index) => value === entries[index][0] && text === entries[index][1]
      );
    if (same) return;
    select.innerHTML = '';
    entries.forEach(([value, text]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      select.appendChild(option);
    });
    select.value = selected;
  }
  // The jump controls offer what exists NOW: this page's single-choice inputs, the chosen
  // input's current choices, and the pages after this one. A last page has nowhere to jump.
  function syncBranchSelects() {
    const blocks = Array.from(pagesHost.querySelectorAll('.app-page'));
    blocks.forEach((block, index) => {
      const pageId = block.dataset.pageId;
      const fieldSelect = block.querySelector('.branch-field');
      const choiceSelect = block.querySelector('.branch-choice');
      const targetSelect = block.querySelector('.branch-target');
      const rows = Array.from(document.querySelectorAll('.app-field'));
      const fields =
        index < blocks.length - 1
          ? rows
              .filter(
                (row) =>
                  row.querySelector('.include').checked &&
                  row.querySelector('.pageof').value === pageId &&
                  row.querySelector('.kind').value === 'select' &&
                  row.querySelector('.choice-display').value !== 'checkbox' &&
                  !row.querySelector('.showwhen').value
              )
              .map((row) => [
                model.fields[Number(row.dataset.field)].id,
                row.querySelector('.field-label').value
              ])
          : [];
      syncOptions(fieldSelect, [['', '(always continue to the next page)'], ...fields]);
      const chosen = fieldSelect.value;
      const row = chosen
        ? rows.find((candidate) => model.fields[Number(candidate.dataset.field)]?.id === chosen)
        : undefined;
      const choices =
        row && row.querySelector('.kind').value === 'select'
          ? row
              .querySelector('.choices')
              .value.split(/\r?\n/)
              .filter((value) => value !== '')
              .map((value) => [value, value])
          : [];
      syncOptions(choiceSelect, [['', '(choose the value)'], ...choices]);
      const later = blocks
        .slice(index + 1)
        .map((target, offset) => [
          target.dataset.pageId,
          target.querySelector('.page-title').value || `Page ${index + offset + 2}`
        ]);
      syncOptions(targetSelect, [['', '(choose the later page)'], ...later]);
      block.querySelector('.branch-when').hidden = !chosen;
    });
  }
  // The field rows offer exactly the pages that exist; a page change keeps each field's place.
  function syncPageSelects() {
    const pages = pageList();
    document.querySelectorAll('.app-field, .app-related').forEach((row) => {
      const select = row.querySelector('.pageof');
      const chosen = select.value;
      select.innerHTML = '';
      pages.forEach((page, index) => {
        const option = document.createElement('option');
        option.value = page.id;
        option.textContent = page.title || `Page ${index + 1}`;
        select.appendChild(option);
      });
      select.value = pages.some((page) => page.id === chosen) ? chosen : pages[0].id;
    });
    pagesHost.querySelectorAll('.app-page').forEach((block, index) => {
      const label = block.querySelector('label');
      label.textContent = `Page ${index + 1} title`;
      label.htmlFor = `page-title-${index}`;
      block.querySelector('.page-title').id = `page-title-${index}`;
      const remove = block.querySelector('[data-page-remove]');
      if (remove) remove.setAttribute('aria-label', `Remove page ${index + 1}`);
    });
    pagesHost.querySelectorAll('[data-page-remove]').forEach((remove) => {
      remove.hidden = pagesHost.querySelectorAll('.app-page').length < 2;
    });
    syncBranchSelects();
  }
  // A page needs an identifier no other page of this form uses. The pages on screen keep
  // the identifiers they were saved with, so the free one is found from those and not from
  // how many pages there are: a form that lost a page, or that was saved with identifiers of
  // another shape, still gets an identifier of its own.
  function freePageId() {
    const used = new Set(
      Array.from(pagesHost.querySelectorAll('.app-page')).map((block) => block.dataset.pageId)
    );
    let number = 1;
    while (used.has(`page-${number}`)) number += 1;
    return `page-${number}`;
  }
  // The included field rows of the form, in the order the editor shows them.
  function includedRows() {
    return Array.from(document.querySelectorAll('.app-field')).filter(
      (row) => row.querySelector('.include').checked
    );
  }
  // The page a field row or a related row is on.
  function pageOf(row) {
    return row.querySelector('.pageof').value;
  }
  // The related groups the form includes on a page: a page with one of them keeps an
  // input of its own, so the schema accepts it.
  function relatedOn(pageId) {
    return Array.from(document.querySelectorAll('.app-related')).filter(
      (row) => row.querySelector('.include-related').checked && pageOf(row) === pageId
    ).length;
  }
  // The inputs the jumps of the form name: a jump needs its input on the page the jump
  // is on, so a field that steers one stays where it is.
  function jumpInputs() {
    const ids = new Set();
    pagesHost.querySelectorAll('.app-page').forEach((block) => {
      const id = block.querySelector('.branch-field').value;
      if (id) ids.add(id);
    });
    return ids;
  }
  // The fields a new page takes, and the page each of them goes to. The new page starts
  // with the form's last field, and every page keeps an input of its own: a page that
  // would be left empty takes the last field of the page before it, so the order in
  // which the visitor answers the questions stays the same. Nothing moves when the form
  // has no field to spare: a page that cannot keep a field of its own is refused by the
  // save, so no page is added that would leave the form unsaveable.
  function planNewPage() {
    const rows = includedRows();
    if (!rows.length) return null;
    const jumps = jumpInputs();
    const blocks = Array.from(pagesHost.querySelectorAll('.app-page'));
    const last = rows[rows.length - 1];
    const moves = [{ row: last, page: null }];
    const moved = (row) => moves.some((move) => move.row === row);
    let index = blocks.findIndex((block) => block.dataset.pageId === pageOf(last));
    if (index < 0) return null;
    while (index >= 0) {
      const pageId = blocks[index].dataset.pageId;
      const kept = rows.filter((row) => pageOf(row) === pageId && !moved(row));
      if (kept.length || relatedOn(pageId)) break;
      // The page would be left empty: it takes the last field of the page before it.
      if (index === 0) return null;
      const previous = blocks[index - 1].dataset.pageId;
      const candidate = rows
        .filter((row) => pageOf(row) === previous && !moved(row))
        .reverse()
        .find((row) => !jumps.has(model.fields[Number(row.dataset.field)].id));
      if (!candidate) return null;
      moves.push({ row: candidate, page: pageId });
      index -= 1;
    }
    return moves;
  }
  function addPage() {
    const moves = planNewPage();
    if (!moves) {
      status.textContent =
        'A new page needs a field of its own, and every page keeps the field it has. This form has no field to move: choose another field for the form first.';
      status.className = 'error';
      status.focus();
      return;
    }
    const id = freePageId();
    const block = document.createElement('div');
    block.className = 'app-page';
    block.dataset.pageId = id;
    block.innerHTML =
      '<div class="field-title"><label></label><input class="page-title" maxlength="120" placeholder="optional" /></div>' +
      '<div class="actions"><button type="button" data-page-move="up">Move up</button><button type="button" data-page-move="down">Move down</button>' +
      '<button type="button" data-page-remove>Remove page (fields move to the page before)</button></div>' +
      '<div class="branch" data-branch-row><label>Jump when this page\'s input matches' +
      '<select class="branch-field"><option value="">(always continue to the next page)</option></select></label>' +
      '<div class="branch-when" hidden><label>…equals<select class="branch-choice"><option value="">(choose the value)</option></select></label>' +
      '<label>…go to<select class="branch-target"><option value="">(choose the later page)</option></select></label></div></div>';
    pagesHost.appendChild(block);
    syncPageSelects();
    // The fields moved after the resync above: the new page starts with the form's last
    // field, and a page that would be left empty takes a field of the page before it.
    moves.forEach((move) => {
      move.row.querySelector('.pageof').value = move.page ?? id;
    });
    syncBranchSelects();
    markDirty();
  }
  function removePage(block) {
    const blocks = Array.from(pagesHost.querySelectorAll('.app-page'));
    if (blocks.length < 2) return;
    const index = blocks.indexOf(block);
    const fallback = blocks[index - 1] || blocks[index + 1];
    block.querySelectorAll('input, select, button').forEach((control) => {
      control.disabled = true;
    });
    document.querySelectorAll('.app-field, .app-related').forEach((row) => {
      const select = row.querySelector('.pageof');
      if (select.value === block.dataset.pageId) select.value = fallback.dataset.pageId;
    });
    block.remove();
    syncPageSelects();
    markDirty();
  }
  function movePage(block, direction) {
    const neighbor = direction === 'up' ? block.previousElementSibling : block.nextElementSibling;
    if (!neighbor) return;
    pagesHost.insertBefore(
      direction === 'up' ? block : neighbor,
      direction === 'up' ? neighbor : block
    );
    syncPageSelects();
    markDirty();
  }
  updateFields();
  syncPageSelects();
  syncCustomerEmailFields();
  form.addEventListener('change', updateFields);
  form.addEventListener('change', syncCustomerEmailFields);
  // Choosing a different jump input starts its value over: the old value belonged to the
  // previous input. Every change re-offers the jump's inputs, choices and later pages, so a
  // page, field or type edit shows up at once - and a selection such an edit broke stays
  // visible as unavailable until the save names it.
  form.addEventListener('change', (event) => {
    const control = event.target;
    if (control && control.classList && control.classList.contains('branch-field')) {
      control.closest('.app-page').querySelector('.branch-choice').value = '';
    }
    syncBranchSelects();
  });
  function markDirty() {
    if (!busy) {
      dirty = true;
      status.className = '';
      status.textContent = 'Unsaved changes';
    }
  }
  form.addEventListener('input', markDirty);
  form.addEventListener('change', markDirty);
  function startRequest(message) {
    busy = true;
    form.querySelectorAll('input, select, textarea, button').forEach((control) => {
      control.disabled = true;
    });
    status.className = '';
    status.textContent = message;
  }
  function send(action) {
    if (busy) return;
    const rows = Array.from(document.querySelectorAll('.app-field'));
    const pages = pageList();
    // A form stays one page - and saves exactly as before - until the creator asks for pages.
    const emitPages =
      pages.length > 1 || pages.some((page) => page.title) || Array.isArray(model.definition.pages);
    // A setting the new input type cannot carry is reported, not dropped quietly: the author
    // decides whether to switch the type back or clear the setting.
    const droppedOmit = [];
    const fields = rows
      .filter((row) => row.querySelector('.include').checked)
      .map((row) => {
        const original = model.fields[Number(row.dataset.field)];
        const signature = row.querySelector('.kind').value === 'signature';
        const kind = signature ? 'file' : row.querySelector('.kind').value;
        const showWhen = row.querySelector('.showwhen').value;
        const readOnly = row.querySelector('.readonly').value;
        // The checkbox says whether the setting is on now: a cleared box is a cleared setting
        // and a newly ticked one is a new setting. The saved value only says what it was, so it
        // must not decide whether a type change is allowed.
        const omit = row.querySelector('.omit').checked;
        if (omit && kind !== 'text') {
          droppedOmit.push(row.querySelector('.field-label').value);
        }
        return {
          ...original,
          label: row.querySelector('.field-label').value,
          kind,
          signature: signature || undefined,
          masked: kind === 'text' ? original.masked : undefined,
          validation: kind === original.kind ? original.validation : undefined,
          helpText: row.querySelector('.help').value,
          required: row.querySelector('.required').checked,
          omitFromWrite: kind === 'text' && omit ? true : undefined,
          maxLength: Number(row.querySelector('.max-length').value),
          maxBytes:
            kind === 'file' && !signature
              ? Math.min(
                  10485760,
                  Math.max(1, Number(row.querySelector('.max-bytes').value) || 2097152)
                )
              : undefined,
          accept:
            kind === 'file' && !signature
              ? row
                  .querySelector('.accept')
                  .value.split(',')
                  .map((value) => value.trim())
                  .filter(Boolean)
              : undefined,
          display: kind === 'select' ? row.querySelector('.choice-display').value : undefined,
          options:
            kind === 'select'
              ? row
                  .querySelector('.choices')
                  .value.split(/\r?\n/)
                  .filter((value) => value !== '')
              : undefined,
          showWhen: showWhen
            ? { fieldId: showWhen, equals: row.querySelector('.showwhen-value').value }
            : undefined,
          readOnly:
            readOnly === 'always'
              ? 'always'
              : readOnly.startsWith('field:')
                ? {
                    fieldId: readOnly.slice('field:'.length),
                    equals: row.querySelector('.readonly-value').value
                  }
                : undefined,
          pageId: emitPages ? row.querySelector('.pageof').value : undefined
        };
      });
    const related = Array.from(document.querySelectorAll('.app-related'))
      .filter((row) => row.querySelector('.include-related').checked)
      .map((row) => {
        const original = model.related[Number(row.dataset.related)];
        return {
          ...original,
          label: row.querySelector('.related-label').value,
          helpText: row.querySelector('.related-help').value,
          minRows: Number(row.querySelector('.related-min').value),
          maxRows: Number(row.querySelector('.related-max').value),
          pageId: emitPages ? row.querySelector('.pageof').value : undefined,
          fields: Array.from(row.querySelectorAll('.related-field:checked')).map(
            (box) => original.fields[Number(box.dataset.field)]
          )
        };
      });
    if (related.length > 5) {
      status.textContent = 'A form can include up to 5 related portals';
      status.className = 'error';
      status.focus();
      return;
    }
    if (related.some((group) => group.fields.length > 10)) {
      status.textContent = 'Choose up to 10 fields from one portal';
      status.className = 'error';
      status.focus();
      return;
    }
    // A required field cannot be left out of the write: the record needs it. The setting is
    // refused here, naming the field that broke, instead of saved and quietly ignored.
    const omittedRequired = fields.find((entry) => entry.omitFromWrite && entry.required);
    if (omittedRequired) {
      status.textContent =
        '“' +
        omittedRequired.label +
        '” is required: a required field cannot be left out of the write.';
      status.className = 'error';
      status.focus();
      return;
    }
    // A setting the new input type cannot carry is reported instead of dropped quietly: the
    // author switches the type back or clears the setting.
    if (droppedOmit.length) {
      status.textContent =
        'Only a text field can be left out of the write: “' +
        droppedOmit.join('”, “') +
        '” is no longer a text field. Switch it back to Text or clear the setting.';
      status.className = 'error';
      status.focus();
      return;
    }
    // A jump that lost its input, its value or its later page is refused here with what to
    // fix, instead of being saved broken or quietly dropped.
    const partial = pages.find(
      (page) => page.branch && (!page.branch.equals || !page.branch.targetPageId)
    );
    if (partial) {
      status.textContent =
        'Each jump needs a value from its input and a later page. Choose both, or continue to the next page instead.';
      status.className = 'error';
      status.focus();
      return;
    }
    if (!form.reportValidity()) return;
    if (!fields.length || fields.length > 100) {
      status.textContent = 'Choose between 1 and 100 fields.';
      status.className = 'error';
      status.focus();
      return;
    }
    const gridColumns = document
      .getElementById('staff-grid-columns')
      .value.split(/\r?\n/)
      .filter((line) => line !== '');
    const dashboardSum = document.getElementById('dashboard-sum').value;
    const dashboardGroup = document.getElementById('dashboard-group').value;
    const dashboardFilter = document.getElementById('dashboard-filter').value;
    if (dashboardSum && !dashboardGroup) {
      status.textContent = 'Choose a field to group the staff dashboard by.';
      status.className = 'error';
      status.focus();
      return;
    }
    const timelineLabel = document.getElementById('timeline-label').value;
    const timelineStart = document.getElementById('timeline-start').value;
    const timelineEnd = document.getElementById('timeline-end').value;
    if (timelineLabel && (!timelineStart || !timelineEnd || timelineStart === timelineEnd)) {
      status.textContent = 'Choose two different Date fields for the staff timeline start and end.';
      status.className = 'error';
      status.focus();
      return;
    }
    const calendarLabel = document.getElementById('calendar-label').value;
    const calendarStart = document.getElementById('calendar-start').value;
    const calendarEnd = document.getElementById('calendar-end').value;
    // Like the timeline, an empty label turns the calendar off.
    if (calendarLabel && !calendarStart) {
      status.textContent = 'Choose a label field and a start Date field for the staff calendar.';
      status.className = 'error';
      status.focus();
      return;
    }
    if (calendarLabel && calendarEnd && calendarEnd === calendarStart) {
      status.textContent =
        'Choose a different Date field for the staff calendar end, or leave it empty for one-day events.';
      status.className = 'error';
      status.focus();
      return;
    }
    startRequest('Saving app…');
    const definition = {
      ...model.definition,
      recordUse: document.getElementById('record-use').value || undefined,
      staffGrid: gridColumns.length ? { columns: gridColumns } : undefined,
      staffDashboard: dashboardSum
        ? {
            sumFieldId: dashboardSum,
            groupFieldId: dashboardGroup,
            ...(dashboardFilter ? { filterFieldId: dashboardFilter } : {})
          }
        : undefined,
      staffTimeline: timelineLabel
        ? {
            labelFieldId: timelineLabel,
            startFieldId: timelineStart,
            endFieldId: timelineEnd
          }
        : undefined,
      staffCalendar: calendarLabel
        ? {
            labelFieldId: calendarLabel,
            startFieldId: calendarStart,
            ...(calendarEnd ? { endFieldId: calendarEnd } : {})
          }
        : undefined,
      title: document.getElementById('title').value,
      description: document.getElementById('description').value,
      submitLabel: document.getElementById('submit-label').value,
      successMessage: document.getElementById('success-message').value,
      branding: {
        organizationName: document.getElementById('organization').value,
        accentColor: document.getElementById('accent').value
      },
      fields,
      related: related.length ? related : undefined
    };
    // The record pages show the checked fields and nothing else; the detail keeps the list's
    // rule, so the list and its detail can never disagree about which records exist.
    const listFields = Array.from(document.querySelectorAll('.list-field:checked')).map(
      (box) => box.dataset.fieldId
    );
    const detailFields = Array.from(document.querySelectorAll('.detail-field:checked')).map(
      (box) => box.dataset.fieldId
    );
    const ruleField = document.querySelector('.list-filter-field').value;
    const ruleValue = document.querySelector('.list-filter-value').value;
    const rule = ruleField ? [{ fieldId: ruleField, equals: ruleValue }] : [];
    const listAccess = document.querySelector('.list-access').value;
    const detailAccess = document.querySelector('.detail-access').value;
    const customerEmailFieldId = document.getElementById('customer-email-field').value;
    const hasCustomerView =
      (listFields.length && listAccess === 'customer') ||
      (detailFields.length && detailAccess === 'customer');
    if (listFields.length || detailFields.length) {
      definition.views = {
        ...(hasCustomerView && customerEmailFieldId ? { customerEmailFieldId } : {}),
        ...(listFields.length
          ? {
              list: {
                fields: listFields,
                filter: rule,
                access: listAccess,
                pageSize: Math.min(
                  100,
                  Math.max(1, Number(document.querySelector('.list-page-size').value) || 20)
                )
              }
            }
          : {}),
        ...(detailFields.length
          ? {
              detail: {
                fields: detailFields,
                filter: rule,
                access: detailAccess
              }
            }
          : {})
      };
    } else {
      delete definition.views;
    }
    const confirmAddress = document.querySelector('.confirm-address').value;
    const confirmSubject = document.querySelector('.confirm-subject').value;
    const confirmBody = document.querySelector('.confirm-body').value;
    if (confirmAddress && confirmSubject && confirmBody) {
      definition.confirmation = {
        addressFieldId: confirmAddress,
        subject: confirmSubject,
        body: confirmBody
      };
    } else {
      delete definition.confirmation;
    }
    const postScript = document.querySelector('.post-script').value.trim();
    if (postScript) definition.postSubmitScript = { name: postScript };
    else delete definition.postSubmitScript;
    if (emitPages) {
      definition.pages = pages.map((page) => {
        const previous = (model.definition.pages || []).find((known) => known.id === page.id);
        return {
          id: page.id,
          title: page.title,
          description: previous ? previous.description : '',
          ...(page.branch ? { branch: page.branch } : {})
        };
      });
    } else {
      delete definition.pages;
    }
    vscode.postMessage({ action, definition });
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    send('save');
  });
  form.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || busy) return;
    if (
      button.dataset.action === 'source' ||
      button.dataset.action === 'draft' ||
      button.dataset.action === 'sample'
    ) {
      vscode.postMessage({ action: button.dataset.action });
      return;
    }
    if (button.hasAttribute('data-page-add')) {
      addPage();
      return;
    }
    if (button.hasAttribute('data-page-remove')) {
      removePage(button.closest('.app-page'));
      return;
    }
    if (button.dataset.pageMove) {
      movePage(button.closest('.app-page'), button.dataset.pageMove);
      return;
    }
    if (button.dataset.action === 'publish') {
      if (dirty) {
        status.textContent = 'Save your changes before preparing this form for publishing.';
        status.className = 'error';
        status.focus();
        return;
      }
      startRequest('Preparing the saved app…');
      vscode.postMessage({ action: 'publish' });
      return;
    }
    if (button.dataset.action) send(button.dataset.action);
    if (button.dataset.move) {
      const row = button.closest('.app-field');
      // A field swaps places with its nearest neighbour on the same page: the order of the
      // answers is the order within each page.
      const rows = Array.from(document.querySelectorAll('.app-field'));
      const page = row.querySelector('.pageof').value;
      const index = rows.indexOf(row);
      let neighbor = null;
      for (
        let step = button.dataset.move === 'up' ? -1 : 1;
        index + step >= 0 && index + step < rows.length;
        step += button.dataset.move === 'up' ? -1 : 1
      ) {
        if (rows[index + step].querySelector('.pageof').value === page) {
          neighbor = rows[index + step];
          break;
        }
      }
      if (!neighbor) return;
      if (button.dataset.move === 'up') row.parentNode.insertBefore(row, neighbor);
      else row.parentNode.insertBefore(neighbor, row);
      markDirty();
    }
  });
  window.addEventListener('message', (event) => {
    if (!event.data || !['saved', 'error', 'unchanged'].includes(event.data.type)) return;
    busy = false;
    if (event.data.type === 'saved') {
      dirty = false;
      // The connection is bound now, so the "Save to switch" notice is already satisfied.
      document.getElementById('connection-notice')?.remove();
    }
    form.querySelectorAll('input, select, textarea, button').forEach((control) => {
      control.disabled = false;
    });
    updateFields();
    status.textContent = event.data.message;
    status.className = event.data.type === 'error' ? 'error' : '';
    if (event.data.type === 'error') status.focus();
  });
})();
