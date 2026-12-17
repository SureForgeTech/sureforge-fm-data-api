'use client';

// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
import type { IntakeRelatedRecords } from '@fmweb/shared';
import { useState } from 'react';
import { checkboxSelection, intakeValueMatches } from '@fmweb/shared';

export interface StaffField {
  id: string;
  fmFieldName: string;
  label: string;
  kind: 'text' | 'email' | 'number' | 'date' | 'textarea' | 'select' | 'file';
  display?: 'dropdown' | 'radio' | 'checkbox';
  showWhen?: { fieldId: string; equals: string };
  /** Locked in the staff editor: always, or while another field equals a value. */
  readOnly?: 'always' | { fieldId: string; equals: string };
  required: boolean;
  maxLength: number;
  options: string[];
}

interface StaffRecordView {
  recordId: string;
  modId?: string;
  values: Record<string, string>;
  related?: IntakeRelatedRecords;
}

interface StaffRelatedGroup { id: string; label: string; fields: Array<{ id: string; label: string }> }

type View =
  | { kind: 'signIn'; error?: string; busy?: boolean }
  | { kind: 'list'; records: StaffRecordView[]; truncated?: boolean; foundCount?: number; error?: string; busy?: boolean; notice?: string }
  | { kind: 'board'; records: StaffRecordView[]; by: string; truncated?: boolean; foundCount?: number; error?: string; busy?: boolean; notice?: string }
  | { kind: 'detail'; record: StaffRecordView; records: StaffRecordView[]; values: Record<string, string>; error?: string; busy?: boolean; notice?: string };

async function staffCall(intakeId: string, payload: Record<string, unknown>): Promise<Response> {
  return fetch(`/api/staff/${encodeURIComponent(intakeId)}`, {
    method: 'POST', cache: 'no-store', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
}

export function StaffApp({ intakeId, title }: { intakeId: string; title: string }): React.JSX.Element {
  const [related, setRelated] = useState<StaffRelatedGroup[]>([]);
  const [fields, setFields] = useState<StaffField[]>([]);
  const [view, setView] = useState<View>({ kind: 'signIn', busy: false });
  const list = (view.kind === 'list' || view.kind === 'board' || view.kind === 'detail') ? view.records : [];

  const loadList = async (into: 'list' | 'board' = 'list', by = ''): Promise<void> => {
    setView(into === 'board' ? { kind: 'board', records: [], by, busy: true } : { kind: 'list', records: [], busy: true });
    const response = await staffCall(intakeId, { action: 'list' }).catch(() => undefined);
    if (!response || response.status === 401) {
      setFields([]);
      setView({ kind: 'signIn', error: 'Staff sign-in is required.' });
      return;
    }
    const body = await response.json().catch(() => undefined) as { records?: StaffRecordView[]; truncated?: boolean; foundCount?: number } | undefined;
    if (!response.ok || !body || !Array.isArray(body.records)) {
      const tooLarge = (body as { status?: string } | undefined)?.status === 'too-large';
      const error = tooLarge ? 'The submissions are too large to list at once.' : 'The submissions are not available right now.';
      setView(into === 'board' ? { kind: 'board', records: [], by, error } : { kind: 'list', records: [], error });
      return;
    }
    setView(into === 'board'
      ? { kind: 'board', records: body.records, by, truncated: body.truncated === true, foundCount: body.foundCount, busy: false }
      : { kind: 'list', records: body.records, truncated: body.truncated === true, foundCount: body.foundCount, busy: false });
  };

  const openRecord = async (record: StaffRecordView, from: StaffRecordView[] = list): Promise<void> => {
    // The list stays beside the record: this is a list-detail view, not a replacement.
    setView({ kind: 'detail', record, records: from, values: { ...record.values }, busy: true });
    const response = await staffCall(intakeId, { action: 'get', recordId: record.recordId }).catch(() => undefined);
    const body = response && response.ok ? await response.json().catch(() => undefined) as { record?: StaffRecordView } | undefined : undefined;
    const fresh = body?.record;
    if (!fresh) {
      // The list is a summary: opening the form on it would save the summary over the record.
      setView({ kind: 'detail', record, records: from, values: { ...record.values },
        error: 'The record could not be read; try again before changing it.', busy: false });
      return;
    }
    setView({
      kind: 'detail', record: fresh, records: from,
      values: Object.fromEntries(fields.map((field) => [field.fmFieldName, fresh.values[field.fmFieldName] ?? ''])),
      busy: false
    });
  };

  const signIn = async (password: string): Promise<void> => {
    setView({ kind: 'signIn', busy: true });
    const response = await staffCall(intakeId, { action: 'signIn', password }).catch(() => undefined);
    if (response?.status === 503) {
      setView({ kind: 'signIn', error: 'Staff review is not enabled for this preview.', busy: false });
      return;
    }
    if (response?.status === 429) {
      setView({ kind: 'signIn', error: 'Too many sign-in attempts. Try again shortly.', busy: false });
      return;
    }
    if (!response || !response.ok) {
      setView({ kind: 'signIn', error: 'That staff password is not accepted.', busy: false });
      return;
    }
    const body = await response.json().catch(() => undefined) as { fields?: StaffField[]; related?: StaffRelatedGroup[] } | undefined;
    if (!Array.isArray(body?.fields)) {
      setView({ kind: 'signIn', error: 'The staff form could not be loaded. Try signing in again.' });
      return;
    }
    setFields(body.fields);setRelated(body.related ?? []);
    await loadList();
  };

  const signOut = async (): Promise<void> => {
    const done = await staffCall(intakeId, { action: 'signOut' }).then((response) => response?.ok === true).catch(() => false);
    setFields([]);
    // On a shared machine, a sign-out that never reached the server leaves the session alive:
    // say so instead of pretending.
    setView(done ? { kind: 'signIn' } : {
      kind: 'signIn', error: 'Sign-out could not reach the server; the session may still be open. Sign out again when the connection returns.'
    });
  };

  const save = async (record: StaffRecordView, values: Record<string, string>, stay: 'board' | 'detail' = 'detail'): Promise<void> => {
    const keep = list;
    const boardBy = view.kind === 'board' ? view.by : '';
    const failed = (error: string): void => {
      setView(stay === 'board'
        ? { kind: 'board', records: keep, by: boardBy, error }
        : { kind: 'detail', record, records: keep, values, error });
    };
    if (!record.modId) {
      failed('This record carries no version; re-open it before saving.');
      return;
    }
    setView(stay === 'board'
      ? { kind: 'board', records: keep, by: boardBy, busy: true }
      : { kind: 'detail', record, records: keep, values, busy: true });
    const response = await staffCall(intakeId, {
      action: 'edit', recordId: record.recordId, modId: record.modId,
      // A file is edited by replacing it, not by re-sending its reference.
      values: Object.fromEntries(fields.filter((field) => field.kind !== 'file').map((field) => [field.id, values[field.fmFieldName] ?? '']))
    }).catch(() => undefined);
    const body = response ? await response.json().catch(() => undefined) as
      { status?: string; modId?: string; errors?: Array<{ message: string }> } | undefined : undefined;
    if (response?.status === 409 && body?.status === 'conflict') {
      // A record changed underneath is refused rather than overwritten, wherever the write came from.
      failed('Someone changed this record since it was opened. Re-open it to see their version before saving again.');
      return;
    }
    if (response?.ok && body?.status === 'ok') {
      const moved = { ...record, modId: body.modId ?? record.modId, values };
      setView(stay === 'board'
        ? { kind: 'board', records: keep.map((item) => item.recordId === moved.recordId ? moved : item), by: boardBy, notice: 'Moved.', busy: false }
        : { kind: 'detail', record: moved, records: keep, values, notice: 'Saved.', busy: false });
      return;
    }
    const server = (body as { error?: string } | undefined)?.error;
    failed(body?.status === 'invalid' && body.errors?.length
      ? body.errors.map((error) => error.message).join(' ')
      : server ?? 'The save did not complete; re-open the record before trying again.');
  };

  // Moving a card writes the grouping field through the same guarded save: the record's modId
  // travels with it, so a record changed underneath is refused rather than overwritten. The
  // list holds a summary - values cut at the list bound - so the move reads the record first:
  // writing the summary would cut whatever lies beyond it.
  const move = async (record: StaffRecordView, by: string, value: string): Promise<void> => {
    setView({ kind: 'board', records: list, by, busy: true });
    const response = await staffCall(intakeId, { action: 'get', recordId: record.recordId }).catch(() => undefined);
    const body = response?.ok ? await response.json().catch(() => undefined) as { record?: StaffRecordView } | undefined : undefined;
    const fresh = body?.record;
    if (!fresh) {
      setView({ kind: 'board', records: list, by, error: 'The record could not be read before the move; open it and try again.' });
      return;
    }
    void save(fresh, { ...fresh.values, [by]: value }, 'board');
  };

  const listTable = (onOpen: (record: StaffRecordView) => void, openLabel: string): React.JSX.Element =>
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead><tr>
        <th align="left">Record</th>
        {fields.map((field) => <th key={field.id} align="left">{field.label}</th>)}
        <th /></tr></thead>
      <tbody>{list.map((record) => <tr key={record.recordId}>
        <td>{record.recordId}</td>
        {fields.map((field) => <td key={field.id}>{field.kind === 'select' && field.display === 'checkbox'
          ? (record.values[field.fmFieldName] ?? '').split(/\r\n|\r|\n/).join(', ') : record.values[field.fmFieldName] ?? ''}</td>)}
        <td><button type="button" onClick={() => void onOpen(record)}>{openLabel}</button></td>
      </tr>)}</tbody>
    </table>;

  return <section aria-label="Staff review">
    <h1 style={{ fontSize: 22, marginTop: 0 }}>{title} — staff review</h1>
    {view.kind === 'signIn'
      ? <SignInForm busy={view.busy} error={view.error} onSignIn={signIn} />
      : <>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
          <a href={`/api/staff/${encodeURIComponent(intakeId)}`} download>Export CSV</a>
          {view.kind !== 'board' ? <button type="button" onClick={() => void loadList('board', fields[0]?.fmFieldName ?? '')}>Status board</button> : null}
          {view.kind === 'board' ? <button type="button" onClick={() => void loadList()}>List</button> : null}
          <button type="button" onClick={() => void signOut()}>Sign out</button>
        </div>
        {view.error ? <p role="alert">{view.error}</p> : undefined}
        {view.notice ? <p role="status">{view.notice}</p> : undefined}
        {view.kind === 'board'
          ? <BoardView
            records={view.records}
            by={view.by}
            fields={fields}
            onChoose={(by) => void loadList('board', by)}
            onOpen={(record) => void openRecord(record, view.records)}
            onMove={move}
          />
          : view.kind === 'list'
            ? <>
              {view.truncated ? <p role="status">This list shows the newest {view.records.length}{view.foundCount !== undefined ? ` of ${view.foundCount}` : ''} submissions. The CSV export says exactly what it carries.</p> : null}
              {view.records.length === 0 ? <p>No submissions yet.</p> : listTable((record) => void openRecord(record, view.records), 'Open')}
            </>
            : <div style={{ display: 'flex', gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 320px', minWidth: 0 }}>{listTable((record) => void openRecord(record, view.records), 'Open beside')}</div>
              <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                <DetailForm
                  fields={fields}
                  values={view.values}
                  storedValues={view.record.values}
                  busy={view.busy}
                  onChange={(name, value) => setView({ ...view, values: { ...view.values, [name]: value } })}
                  onBack={() => void loadList()}
                  onSave={(values) => void save(view.record, values)}
                />
                {related.length ? <p>Staff can view related rows but cannot edit them yet.</p> : null}
                {related.map((group) => <section key={group.id} aria-label={group.label}>
                  <h3>{group.label}</h3>
                  {(view.record.related?.[group.id] ?? []).map((row) => <div key={row.recordId}>
                    <p>Row {row.recordId}</p>
                    <dl>{group.fields.map((field) => <div key={field.id}><dt>{field.label}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{row.values[field.id] ?? ''}</dd></div>)}</dl>
                  </div>)}
                </section>)}
              </div>
            </div>}
      </>}
  </section>;
}

/** The board: the same list, grouped by one field, with each card movable to another column. */
function BoardView({ records, by, fields, onChoose, onOpen, onMove }: {
  records: StaffRecordView[];
  by: string;
  fields: StaffField[];
  onChoose: (by: string) => void;
  onOpen: (record: StaffRecordView) => void;
  onMove: (record: StaffRecordView, by: string, value: string) => void;
}): React.JSX.Element {
  const columns = [...new Set(records.map((record) => String(record.values[by] ?? '')))];
  return <>
    <label>Group by
      <select value={by} onChange={(event) => onChoose(event.target.value)}>
        {fields.map((field) => <option key={field.id} value={field.fmFieldName}>{field.label}</option>)}
      </select>
    </label>
    <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap', marginTop: 12 }}>
      {columns.map((column) => <div key={column} style={{ flex: '1 1 220px', minWidth: 0, border: '1px solid', borderRadius: 6, padding: 12 }}>
        <h2 style={{ fontSize: 16, marginTop: 0 }}>{column || '(empty)'}</h2>
        {records.filter((record) => String(record.values[by] ?? '') === column).map((record) => <div key={record.recordId}
          style={{ border: '1px solid', borderRadius: 6, padding: 8, marginBottom: 8 }}>
          <p style={{ margin: '0 0 8px' }}>{fields.slice(0, 2).map((field) => String(record.values[field.fmFieldName] ?? '')).filter(Boolean).join(' · ') || record.recordId}</p>
          <button type="button" onClick={() => onOpen(record)}>Open</button>{' '}
          <label>Move to
            <select value={column} onChange={(event) => onMove(record, by, event.target.value)}>
              {columns.map((target) => <option key={target} value={target}>{target || '(empty)'}</option>)}
            </select>
          </label>
        </div>)}
      </div>)}
    </div>
  </>;
}

function SignInForm({ busy, error, onSignIn }: { busy?: boolean; error?: string; onSignIn: (password: string) => void }): React.JSX.Element {
  const [password, setPassword] = useState('');
  return <form onSubmit={(event) => { event.preventDefault(); onSignIn(password); }}>
    <p>Sign in to review the submissions.</p>
    {error ? <p role="alert">{error}</p> : undefined}
    <label>Staff password
      <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" />
    </label>
    <button type="submit" disabled={busy || password.length === 0}>Sign in</button>
  </form>;
}

function DetailForm({ fields, values, storedValues, busy, onChange, onBack, onSave }: {
  fields: StaffField[];
  values: Record<string, string>;
  storedValues: Record<string, string>;
  busy?: boolean;
  onChange: (name: string, value: string) => void;
  onBack: () => void;
  onSave: (values: Record<string, string>) => void;
}): React.JSX.Element {
  const visibleFields = fields.filter((field) => {
    const rule = field.showWhen;
    if (!rule) return true;
    const controller = fields.find((candidate) => candidate.id === rule.fieldId);
    return intakeValueMatches(controller, controller ? values[controller.fmFieldName] : undefined, rule.equals);
  });
  // The same rule the server enforces: locked in this state means not editable. A disabled
  // control keeps its value here because the values come from state, not from the form.
  const locked = (field: StaffField): boolean => {
    const rule = field.readOnly;
    if (!rule) return false;
    if (rule === 'always') return true;
    const controller = fields.find((candidate) => candidate.id === rule.fieldId);
    return controller !== undefined && [storedValues, values].some((state) =>
      intakeValueMatches(controller, state[controller.fmFieldName], rule.equals));
  };
  return <form onSubmit={(event) => { event.preventDefault(); onSave(values); }}>
    <button type="button" onClick={onBack}>Back to the list</button>
    {visibleFields.map((field) => field.kind === 'select' && (field.display === 'radio' || field.display === 'checkbox')
      ? <fieldset key={field.id} role={field.display === 'radio' ? 'radiogroup' : undefined} aria-labelledby={`choice-${field.id}-label`}>
        <legend id={`choice-${field.id}-label`}>{field.label}{field.required ? ' (required)' : ''}{locked(field) ? ' (read-only)' : ''}</legend>
        {Array.from(new Set([...field.options, ...(field.display === 'checkbox' ? (values[field.fmFieldName] ?? '').split(/\r\n|\r|\n/).filter(Boolean)
          : [values[field.fmFieldName] ?? '', ...(field.required ? [] : [''])].filter((item) => item !== '' || !field.required))])).map((option) => {
          const value = values[field.fmFieldName] ?? '';
          const selected = value.split(/\r\n|\r|\n/).filter(Boolean);
          return <label key={option}><input type={field.display === 'checkbox' ? 'checkbox' : 'radio'}
            name={`choice-${field.id}`} value={option} disabled={locked(field)} checked={field.display === 'checkbox' ? selected.includes(option) : value === option}
            onChange={(event) => onChange(field.fmFieldName, field.display === 'checkbox'
              ? checkboxSelection(value, event.target.checked ? [...selected, option] : selected.filter((item) => item !== option)).replace(/\r\n|\n/g, '\r')
              : option)} />{option === '' ? '(empty)' : option}</label>;
        })}
      </fieldset>
      : <p key={field.id}>
      <label>{field.label}{field.required ? ' *' : ''}{locked(field) ? ' (read-only)' : ''}
        {field.kind === 'file'
          ? <input readOnly value={values[field.fmFieldName] ?? ''} />
          : field.kind === 'textarea'
          ? <textarea value={values[field.fmFieldName] ?? ''} maxLength={field.maxLength} disabled={locked(field)}
            onChange={(event) => onChange(field.fmFieldName, event.target.value)} />
          : field.kind === 'select'
            ? <select value={values[field.fmFieldName] ?? ''} disabled={locked(field)} onChange={(event) => onChange(field.fmFieldName, event.target.value)}>
              <option value="">—</option>
              {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
            : <input
              type={field.kind === 'email' ? 'email' : field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : 'text'}
              value={values[field.fmFieldName] ?? ''} maxLength={field.maxLength} disabled={locked(field)}
              onChange={(event) => onChange(field.fmFieldName, event.target.value)} />}
      </label>
    </p>)}
    <button type="submit" disabled={busy}>Save</button>
  </form>;
}
