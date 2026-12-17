(() => {
  const vscode = acquireVsCodeApi();
  const model = JSON.parse(document.getElementById('app-model').textContent);
  const form = document.getElementById('app-form');
  const status = document.getElementById('status');
  const pagesHost = document.getElementById('pages');
  let busy = false;
  let dirty = model.initiallyUnsaved === true;
  let nextPageNumber = pagesHost.querySelectorAll('.app-page').length + 1;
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
  function pageList() {
    return Array.from(pagesHost.querySelectorAll('.app-page')).map((block) => ({
      id: block.dataset.pageId,
      title: block.querySelector('.page-title').value
    }));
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
  }
  function addPage() {
    const id = `page-${nextPageNumber}`;
    nextPageNumber += 1;
    const block = document.createElement('div');
    block.className = 'app-page';
    block.dataset.pageId = id;
    block.innerHTML =
      '<div class="field-title"><label></label><input class="page-title" maxlength="120" placeholder="optional" /></div>' +
      '<div class="actions"><button type="button" data-page-move="up">Move up</button><button type="button" data-page-move="down">Move down</button>' +
      '<button type="button" data-page-remove>Remove page (fields move to the page before)</button></div>';
    pagesHost.appendChild(block);
    syncPageSelects();
    // Every page needs a field of its own, so a new page starts with the form's last
    // included one - an unchecked field would leave the page empty and the save refused.
    const rows = Array.from(document.querySelectorAll('.app-field')).filter(
      (row) => row.querySelector('.include').checked
    );
    if (rows.length) rows[rows.length - 1].querySelector('.pageof').value = id;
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
  form.addEventListener('change', updateFields);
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
    const fields = rows
      .filter((row) => row.querySelector('.include').checked)
      .map((row) => {
        const original = model.fields[Number(row.dataset.field)];
        const kind = row.querySelector('.kind').value;
        const showWhen = row.querySelector('.showwhen').value;
        const readOnly = row.querySelector('.readonly').value;
        return {
          ...original,
          label: row.querySelector('.field-label').value,
          kind,
          masked: kind === 'text' ? original.masked : undefined,
          validation: kind === original.kind ? original.validation : undefined,
          helpText: row.querySelector('.help').value,
          required: row.querySelector('.required').checked,
          maxLength: Number(row.querySelector('.max-length').value),
          maxBytes:
            kind === 'file'
              ? Math.min(
                  10485760,
                  Math.max(1, Number(row.querySelector('.max-bytes').value) || 2097152)
                )
              : undefined,
          accept:
            kind === 'file'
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
    if (!form.reportValidity()) return;
    if (!fields.length || fields.length > 100) {
      status.textContent = 'Choose between 1 and 100 fields.';
      status.className = 'error';
      status.focus();
      return;
    }
    startRequest('Saving app…');
    const definition = {
      ...model.definition,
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
    if (listFields.length || detailFields.length) {
      definition.views = {
        ...(listFields.length
          ? {
              list: {
                fields: listFields,
                filter: rule,
                access: document.querySelector('.list-access').value,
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
                access: document.querySelector('.detail-access').value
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
          description: previous ? previous.description : ''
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
    if (event.data.type === 'saved') dirty = false;
    form.querySelectorAll('input, select, textarea, button').forEach((control) => {
      control.disabled = false;
    });
    updateFields();
    status.textContent = event.data.message;
    status.className = event.data.type === 'error' ? 'error' : '';
    if (event.data.type === 'error') status.focus();
  });
})();
