'use client';

// fmweb-managed: runtime template v19. Preview session security; keep this file identical to the shipped template.
import { useState } from 'react';

export interface StaffField {
  id: string;
  fmFieldName: string;
  label: string;
  kind: 'text' | 'email' | 'number' | 'date' | 'textarea' | 'select';
  required: boolean;
  maxLength: number;
  options: string[];
}

interface StaffRecordView {
  recordId: string;
  modId?: string;
  values: Record<string, string>;
}

type View =
  | { kind: 'signIn'; error?: string; busy?: boolean }
  | { kind: 'list'; records: StaffRecordView[]; truncated?: boolean; foundCount?: number; error?: string; busy?: boolean; notice?: string }
  | { kind: 'detail'; record: StaffRecordView; values: Record<string, string>; error?: string; busy?: boolean; notice?: string };

async function staffCall(intakeId: string, payload: Record<string, unknown>): Promise<Response> {
  return fetch(`/api/staff/${encodeURIComponent(intakeId)}`, {
    method: 'POST', cache: 'no-store', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
}

export function StaffApp({ intakeId, title, fields }: { intakeId: string; title: string; fields: StaffField[] }): React.JSX.Element {
  const [view, setView] = useState<View>({ kind: 'signIn', busy: false });

  const loadList = async (): Promise<void> => {
    setView({ kind: 'list', records: [], busy: true });
    const response = await staffCall(intakeId, { action: 'list' }).catch(() => undefined);
    if (!response || response.status === 401) { setView({ kind: 'signIn', error: 'Staff sign-in is required.' }); return; }
    const body = await response.json().catch(() => undefined) as { records?: StaffRecordView[]; truncated?: boolean; foundCount?: number } | undefined;
    if (!response.ok || !body || !Array.isArray(body.records)) {
      // The list route answers a too-large reply with its own status - not an error message,
      // and not advice to export: an export carries larger values and fails the same bound.
      const tooLarge = (body as { status?: string } | undefined)?.status === 'too-large';
      setView({ kind: 'list', records: [], error: tooLarge
        ? 'The submissions are too large to list at once.'
        : 'The submissions are not available right now.' });
      return;
    }
    setView({ kind: 'list', records: body.records, truncated: body.truncated === true, foundCount: body.foundCount, busy: false });
  };

  const openRecord = async (record: StaffRecordView): Promise<void> => {
    setView({ kind: 'detail', record, values: { ...record.values }, busy: true });
    const response = await staffCall(intakeId, { action: 'get', recordId: record.recordId }).catch(() => undefined);
    const body = response && response.ok ? await response.json().catch(() => undefined) as { record?: StaffRecordView } | undefined : undefined;
    const fresh = body?.record ?? record;
    setView({
      kind: 'detail', record: fresh,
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
    await loadList();
  };

  const signOut = async (): Promise<void> => {
    const done = await staffCall(intakeId, { action: 'signOut' }).then((response) => response?.ok === true).catch(() => false);
    // On a shared machine, a sign-out that never reached the server leaves the session alive:
    // say so instead of pretending.
    setView(done ? { kind: 'signIn' } : {
      kind: 'signIn', error: 'Sign-out could not reach the server; the session may still be open. Sign out again when the connection returns.'
    });
  };

  const save = async (record: StaffRecordView, values: Record<string, string>): Promise<void> => {
    if (!record.modId) {
      setView({ kind: 'detail', record, values, error: 'This record carries no version; re-open it before saving.' });
      return;
    }
    setView({ kind: 'detail', record, values, busy: true });
    const response = await staffCall(intakeId, {
      action: 'edit', recordId: record.recordId, modId: record.modId,
      values: Object.fromEntries(fields.map((field) => [field.id, values[field.fmFieldName] ?? '']))
    }).catch(() => undefined);
    const body = response ? await response.json().catch(() => undefined) as
      { status?: string; modId?: string; errors?: Array<{ message: string }> } | undefined : undefined;
    if (response?.status === 409 && body?.status === 'conflict') {
      setView({
        kind: 'detail', record, values,
        error: 'Someone changed this record since it was opened. Re-open it to see their version before saving again.'
      });
      return;
    }
    if (response?.ok && body?.status === 'ok') {
      setView({
        kind: 'detail', record: { ...record, modId: body.modId ?? record.modId }, values,
        notice: 'Saved.', busy: false
      });
      return;
    }
    const message = body?.status === 'invalid' && body.errors?.length
      ? body.errors.map((error) => error.message).join(' ')
      : 'The save did not complete; re-open the record before trying again.';
    setView({ kind: 'detail', record, values, error: message, busy: false });
  };

  return <section aria-label="Staff review">
    <h1 style={{ fontSize: 22, marginTop: 0 }}>{title} — staff review</h1>
    {view.kind === 'signIn'
      ? <SignInForm busy={view.busy} error={view.error} onSignIn={signIn} />
      : view.kind === 'list'
        ? <>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
            <a href={`/api/staff/${encodeURIComponent(intakeId)}`} download>Export CSV</a>
            <button type="button" onClick={() => void signOut()}>Sign out</button>
          </div>
          {view.truncated ? <p role="status">This list shows the newest {view.records.length}{view.foundCount !== undefined ? ` of ${view.foundCount}` : ''} submissions. The CSV export says exactly what it carries.</p> : undefined}
          {view.error ? <p role="alert">{view.error}</p> : undefined}
          {view.notice ? <p role="status">{view.notice}</p> : undefined}
          {view.records.length === 0
            ? <p>No submissions yet.</p>
            : <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th align="left">Record</th>
                {fields.map((field) => <th key={field.id} align="left">{field.label}</th>)}
                <th /></tr></thead>
              <tbody>{view.records.map((record) => <tr key={record.recordId}>
                <td>{record.recordId}</td>
                {fields.map((field) => <td key={field.id}>{record.values[field.fmFieldName] ?? ''}</td>)}
                <td><button type="button" onClick={() => void openRecord(record)}>Open</button></td>
              </tr>)}</tbody>
            </table>}
        </>
        : <DetailForm
          fields={fields}
          values={view.values}
          busy={view.busy}
          error={view.error}
          notice={view.notice}
          onChange={(name, value) => setView({ ...view, values: { ...view.values, [name]: value } })}
          onBack={() => void loadList()}
          onSave={(values) => void save(view.record, values)}
        />}
  </section>;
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

function DetailForm({ fields, values, busy, error, notice, onChange, onBack, onSave }: {
  fields: StaffField[];
  values: Record<string, string>;
  busy?: boolean;
  error?: string;
  notice?: string;
  onChange: (name: string, value: string) => void;
  onBack: () => void;
  onSave: (values: Record<string, string>) => void;
}): React.JSX.Element {
  return <form onSubmit={(event) => { event.preventDefault(); onSave(values); }}>
    <button type="button" onClick={onBack}>Back to the list</button>
    {error ? <p role="alert">{error}</p> : undefined}
    {notice ? <p role="status">{notice}</p> : undefined}
    {fields.map((field) => <p key={field.id}>
      <label>{field.label}{field.required ? ' *' : ''}
        {field.kind === 'textarea'
          ? <textarea value={values[field.fmFieldName] ?? ''} maxLength={field.maxLength}
            onChange={(event) => onChange(field.fmFieldName, event.target.value)} />
          : field.kind === 'select'
            ? <select value={values[field.fmFieldName] ?? ''} onChange={(event) => onChange(field.fmFieldName, event.target.value)}>
              <option value="">—</option>
              {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
            : <input
              type={field.kind === 'email' ? 'email' : field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : 'text'}
              value={values[field.fmFieldName] ?? ''} maxLength={field.maxLength}
              onChange={(event) => onChange(field.fmFieldName, event.target.value)} />}
      </label>
    </p>)}
    <button type="submit" disabled={busy}>Save</button>
  </form>;
}
