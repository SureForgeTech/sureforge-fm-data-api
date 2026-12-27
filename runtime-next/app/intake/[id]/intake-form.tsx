'use client';

// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import * as React from 'react';
import { SignatureField, type SignatureDraft } from './signature-field';
import { LayoutContainer, intakeRelatedRowLayout, hiddenFieldIds, intakePageLayout, intakePath, reachableInputIds, type IntakeDefinition, type IntakeValidationError, type LayoutDefinition, validateIntakePage, validateIntakeSubmission } from '@fmweb/shared';

export function IntakeForm({ definition, layout, mode = 'sample', published = false, sampleListHref, initialRelease }: {
  definition: IntakeDefinition; layout: LayoutDefinition; mode?: 'sample' | 'filemaker'; published?: boolean; sampleListHref?: string;
  initialRelease?: string;
}): React.JSX.Element {
  const [values, setValues] = React.useState<Record<string, string>>({});
  const initialRows = (): Record<string, Array<Record<string, string>>> => Object.fromEntries((definition.related ?? []).map((group) => [group.id, Array.from({ length: Math.max(group.minRows, 1) }, () => ({}))]));
  const [relatedValues, setRelatedValues] = React.useState(initialRows);
  const relatedRowLayout = React.useMemo(() => {
    const cached = new Map<string, LayoutDefinition>();
    return (group: NonNullable<IntakeDefinition['related']>[number], rowIndex: number, rowHasValues = false): LayoutDefinition => {
      const groupIndex = definition.related!.indexOf(group);
      const key = `${groupIndex}.${rowIndex}.${rowHasValues}`;
      let row = cached.get(key);
      if (!row) {
        row = intakeRelatedRowLayout(definition, layout, group, groupIndex, rowIndex, rowHasValues);
        cached.set(key, row);
      }
      return row;
    };
  }, [definition, layout]);
  const relatedFocus = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    if (relatedFocus.current) { const target = relatedFocus.current;relatedFocus.current = undefined;focusField(target); }
  }, [relatedValues]);
  // The current page is named, not numbered. The walk below re-routes as answers arrive, and a
  // named page keeps its place across the re-route instead of sliding to whatever index it had.
  const [currentId, setCurrentId] = React.useState<string | undefined>(undefined);
  // THE path calculation, shared with the server's final validation: these pages in this order,
  // Back steps to the page before the current one in the walk (the walk only changes where the
  // visitor stands - on the jumping page - so the page behind them is always one they visited),
  // and Next steps forward one.
  const path = React.useMemo(() => intakePath(definition, values), [definition, values]);
  const pageIndex = Math.max(0, path.findIndex((candidate) => candidate.id === currentId));
  const page = path[pageIndex]!;
  const paged = path.length > 1;
  // What these answers reach: fields and related groups on the walked pages. The same set the
  // server derives from the same walk, so the browser and the write never disagree.
  const reached = React.useMemo(() => reachableInputIds(definition, values), [definition, values]);
  const pendingFocus = React.useRef<string | undefined>(undefined);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const previousPage = React.useRef(pageIndex);
  const formHeading = React.useRef<HTMLHeadingElement>(null);
  const receiptHeading = React.useRef<HTMLHeadingElement>(null);
  const receiptFocus = React.useRef(false);
  const restartFocus = React.useRef(false);
  const receiptDescription = React.useId();
  const [errors, setErrors] = React.useState<IntakeValidationError[]>([]);
  const [status, setStatus] = React.useState<'checking' | 'editing' | 'submitting' | 'accepted' | 'uncertain'>(mode === 'filemaker' ? 'checking' : 'editing');
  const [receipt, setReceipt] = React.useState('');
  const [emailNote, setEmailNote] = React.useState<string | undefined>(undefined);
  const [shownEmail, setShownEmail] = React.useState<{ subject: string; text: string } | undefined>(undefined);
  const [width, setWidth] = React.useState(Math.min(640, layout.canvas.width));
  const busy = React.useRef(false);
  const submissionId = React.useRef<string | undefined>(undefined);
  const canvasHost = React.useRef<HTMLDivElement>(null);
  const summary = React.useRef<HTMLDivElement>(null);

  // The page check: the server's verdict on the page the visitor is leaving. The ref keeps a
  // second click from starting a second check; the state shows it and holds the form still
  // until the answer arrives, so the answers the server checked are the answers on screen.
  const pageCheckInFlight = React.useRef(false);
  const [checkingPage, setCheckingPage] = React.useState(false);
  const locked = status !== 'editing' || checkingPage;

  // The release this page was opened on, and the last release a check confirmed. The notice
  // appears only when two known releases differ: an unknown version or a failed check changes
  // neither, so an inconclusive check can never claim a change it did not see.
  const [servedRelease, setServedRelease] = React.useState<string | undefined>(
    initialRelease && initialRelease !== 'unknown' ? initialRelease : undefined);
  const [checkedRelease, setCheckedRelease] = React.useState<string | undefined>(undefined);
  const releaseNotice = servedRelease !== undefined && checkedRelease !== undefined
    && checkedRelease !== servedRelease;
  // A reload may only be offered while this page holds nothing a reload would destroy: a
  // submission still in flight would lose its response and leave the attempt pending, so the
  // next visit opens on the uncertain state without the receipt; an uncertain outcome is
  // already telling the visitor to keep the page open; and a sample receipt is kept nowhere
  // but here. A FileMaker receipt is written to session storage with the attempt, so a reload
  // restores it and the offer still stands there.
  const refreshBlocked = status === 'submitting' || status === 'uncertain'
    || (status === 'accepted' && mode !== 'filemaker');
  // Signatures on screen that the form does not hold yet: submitting now would lose them.
  const [signatureDrafts, setSignatureDrafts] = React.useState<Record<string, SignatureDraft>>({});
  const keepDraft = (id: string, draft: SignatureDraft | undefined): void => setSignatureDrafts((current) => {
    if (draft) return { ...current, [id]: draft };
    return current[id] ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)) : current;
  });
  // What a refresh would throw away: the answers still held in memory. After the submission is
  // accepted no answer is left to lose; a receipt only this page holds is guarded above.
  const answersAtRisk = status !== 'accepted'
    && (Object.keys(signatureDrafts).length > 0 || Object.values(values).some((value) => value !== '')
      || Object.values(relatedValues).some((rows) => rows.some((row) => Object.values(row).some((value) => value !== ''))));
  // One decision gets one warning: once the visitor accepts the refresh, the browser's own
  // leave-warning stays quiet for that reload, and speaks again if the page survives it.
  const refreshing = React.useRef(false);
  React.useEffect(() => {
    if (!answersAtRisk) return;
    const warn = (event: BeforeUnloadEvent): void => {
      if (refreshing.current) return;
      event.preventDefault();event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); };
  }, [answersAtRisk]);
  // The open page reads the portal's own no-store health version on an interval and whenever the
  // tab comes back. Nothing reloads on its own: the answers stay while the visitor decides.
  React.useEffect(() => {
    let active = true;
    const check = async (): Promise<void> => {
      try {
        const response = await fetch('/api/health', { cache: 'no-store' });
        if (!response.ok) return;
        const body: unknown = await response.json();
        const version = body && typeof body === 'object' ? (body as { version?: unknown }).version : undefined;
        if (typeof version !== 'string' || !version || version === 'unknown') return;
        if (!active) return;
        setServedRelease((current) => current ?? version);
        setCheckedRelease(version);
      } catch { /* a check that fails says nothing about the release */ }
    };
    const timer = setInterval(() => { void check(); }, 60_000);
    const checkWhenVisible = (): void => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', checkWhenVisible);
    window.addEventListener('focus', checkWhenVisible);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', checkWhenVisible);
      window.removeEventListener('focus', checkWhenVisible);
    };
  }, []);

  // The storage key names the duplicate-protection state, so it keeps its name even though the
  // wording around it no longer says "registration".
  const attemptKey = `fmweb.registration.v1.${definition.id}.${definition.layoutId}`;
  React.useEffect(() => {
    if (mode !== 'filemaker') return;
    try {
      const stored = sessionStorage.getItem(attemptKey);
      if (!stored) { setStatus('editing');return; }
      const attempt: unknown = JSON.parse(stored);
      const value = attempt && typeof attempt === 'object' ? attempt as Record<string, unknown> : {};
      if (typeof value.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id)) throw new Error('Invalid safety state.');
      submissionId.current = value.id;busy.current = true;
      if (value.state === 'accepted' && typeof value.receipt === 'string' && /^[a-z0-9-]{1,80}$/i.test(value.receipt)) {
        setReceipt(value.receipt);setStatus('accepted');setEmailNote(savedNote(value.emailFailed === true, value.filesFailed === true, readScriptOutcome(value)));
      } else setStatus('uncertain');
    } catch {
      setErrors([{ code: 'shape', message: 'Submission safety state could not be restored. Enable session storage and ask the app operator to check any earlier submission.' }]);
      setStatus('uncertain');busy.current = true;
    }
  }, [mode, attemptKey]);

  function readScriptOutcome(value: Record<string, unknown>): 'completed' | 'failed' | 'timed_out' | undefined {
    if (value.scriptOutcome === 'completed' || value.scriptOutcome === 'failed' || value.scriptOutcome === 'timed_out') {
      return value.scriptOutcome;
    }
    return value.scriptFailed === true ? 'failed' : undefined;
  }

  // The note beside a saved record: kept as flags and outcome with the accepted attempt, so a reload
  // still says what did not happen. Fixed text only; no answer or token is stored.
  function savedNote(emailFailed: boolean, filesFailed: boolean, scriptOutcome?: 'completed' | 'failed' | 'timed_out'): string | undefined {
    const notes = [emailFailed ? 'The confirmation email could not be sent.' : '',
      !filesFailed ? '' : definition.fields.some((field) => field.signature)
        ? 'Your signature or a file could not be saved with it. Do not submit again; tell the people who run this form.'
        : 'An uploaded file could not be attached to the record.',
      scriptOutcome === 'timed_out'
        ? 'The portal stopped waiting for the follow-up script, which may still be running on FileMaker Server. ' +
          'Do not resubmit. Ask the app operator to verify that it completed.'
        : scriptOutcome === 'failed'
          ? 'The follow-up server-side script did not complete. Do not resubmit; ask the app operator to check the record.'
          : ''].filter(Boolean);
    return notes.length ? `Your submission is saved. ${notes.join(' ')}` : undefined;
  }
  function storeAttempt(state: 'pending' | 'accepted', receipt?: string, failed: { emailFailed?: true; filesFailed?: true; scriptFailed?: true; scriptOutcome?: 'failed' | 'timed_out' } = {}): void {
    if (mode !== 'filemaker') return;
    const stored = JSON.stringify({ state, id: submissionId.current, ...(receipt ? { receipt } : {}), ...failed });
    sessionStorage.setItem(attemptKey, stored);
    if (sessionStorage.getItem(attemptKey) !== stored) throw new Error('Safety state unavailable.');
  }
  function clearAttempt(): void {
    if (mode !== 'filemaker') return;
    sessionStorage.removeItem(attemptKey);
    if (sessionStorage.getItem(attemptKey) !== null) throw new Error('Safety state unavailable.');
  }
  function startAnother(): void {
    try {
      clearAttempt();submissionId.current = undefined;busy.current = false;
      restartFocus.current = true;
      // An upload still on its way belongs to the submission that is over.
      pendingUploads.current.clear();setSignatureDrafts({});
      setCurrentId(undefined);
      setValues({});setUploads({});setRound((current) => current + 1);setRelatedValues(initialRows());setErrors([]);setReceipt('');setStatus('editing');
    } catch { setErrors([{ code: 'shape', message: 'Enable session storage before starting another submission.' }]); }
  }
  // Refreshing is the visitor's decision, and the browser warns first while answers are held
  // only here on the page: nothing is written to browser storage to bring them back.
  function refreshPage(): void {
    if (answersAtRisk && !window.confirm('Refreshing this page discards the answers you have entered. Refresh anyway?')) return;
    refreshing.current = true;
    window.location.reload();
    // If the browser's own warning is declined the page stays; answers are at risk again.
    setTimeout(() => { refreshing.current = false; }, 0);
  }
  React.useEffect(() => { if (errors.length) summary.current?.focus(); }, [errors]);
  // Keyboard continuity: arriving on a page puts the reader at its heading, or at the field an
  // error named. The form does not grab focus on first paint.
  React.useEffect(() => {
    const moved = previousPage.current !== pageIndex;
    previousPage.current = pageIndex;
    if (pendingFocus.current !== undefined) {
      const target = pendingFocus.current;pendingFocus.current = undefined;focusField(target);return;
    }
    if (moved) heading.current?.focus();
  }, [pageIndex]);
  React.useEffect(() => {
    if (status === 'accepted' && receiptFocus.current) {
      receiptFocus.current = false;
      receiptHeading.current?.focus();
    }
    if (status === 'editing' && restartFocus.current) {
      restartFocus.current = false;
      formHeading.current?.focus();
    }
  }, [status]);
  React.useEffect(() => {
    const host = canvasHost.current;
    const measure = (): void => setWidth(Math.max(1, Math.min(layout.canvas.width,
      host?.getBoundingClientRect().width || window.innerWidth - 48)));
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    if (host) observer?.observe(host);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [layout.canvas.width]);

  const [uploads, setUploads] = React.useState<Record<string, string | undefined>>({});
  const pendingUploads = React.useRef(new Map<string, symbol>());
  // Each submission gets signature boxes and file inputs of its own, so nothing of the last
  // person's stays in them.
  const [round, setRound] = React.useState(0);
  const upload = async (field: { id: string; label: string; required?: boolean }, file: File | undefined, shown = file?.name): Promise<void> => {
    // A locked form takes no new file: while the page check runs, the answers on screen are the
    // answers the server is checking, and the file input is disabled with the rest of the form.
    if (!file || locked) return;
    const attempt = Symbol();
    pendingUploads.current.set(field.id, attempt);
    const body = new FormData();
    body.append('field', field.id);
    body.append('file', file);
    const response = await fetch(`/api/intake/${definition.id}/upload?field=${encodeURIComponent(field.id)}`, { method: 'POST', body, cache: 'no-store' })
      .catch(() => undefined);
    const outcome = await response?.json().catch(() => undefined) as { token?: string; error?: string } | undefined;
    if (pendingUploads.current.get(field.id) !== attempt) return;
    pendingUploads.current.delete(field.id);
    if (!response?.ok || !outcome?.token) {
      setErrors([{ fieldId: field.id, code: 'value', message: `This could not be accepted. ${outcome?.error ?? (shown === file.name ? 'Try a different file.' : 'Try again.')}` }]);
      return;
    }
    setUploads((current) => ({ ...current, [field.id]: shown }));
    keepDraft(field.id, undefined);
    setErrors((current) => current.filter((error) => error.fieldId !== field.id));
    setValues((current) => ({ ...current, [field.id]: outcome.token! }));
  };

  // When an answer re-routes the walk, the pages it no longer reaches give up their values,
  // their related rows and their staged uploads - discarded here, so none of them can ride
  // along into the write. A page that becomes reachable again starts with its starter rows,
  // exactly as a first visit does.
  React.useLayoutEffect(() => {
    for (const id of pendingUploads.current.keys()) {
      if (!reached.has(id)) pendingUploads.current.delete(id);
    }
    setValues((current) => {
      const kept = Object.fromEntries(Object.entries(current).filter(([id]) => reached.has(id)));
      return Object.keys(kept).length === Object.keys(current).length ? current : kept;
    });
    setRelatedValues((current) => {
      const kept = Object.fromEntries(Object.entries(current).filter(([id]) => reached.has(id)));
      for (const group of definition.related ?? []) {
        if (reached.has(group.id) && !kept[group.id]) {
          kept[group.id] = Array.from({ length: Math.max(group.minRows, 1) }, () => ({}));
        }
      }
      const same = Object.keys(kept).length === Object.keys(current).length
        && Object.keys(current).every((id) => kept[id] === current[id]);
      return same ? current : kept;
    });
    setSignatureDrafts((current) => {
      const kept = Object.fromEntries(Object.entries(current).filter(([id]) => reached.has(id)));
      return Object.keys(kept).length === Object.keys(current).length ? current : kept;
    });
    setUploads((current) => {
      const kept = Object.fromEntries(Object.entries(current).filter(([id]) => reached.has(id)));
      return Object.keys(kept).length === Object.keys(current).length ? current : kept;
    });
  }, [reached, definition.related]);

  const hiddenNow = hiddenFieldIds(definition, values);
  const fileFields = page.fields.filter((field) => field.kind === 'file' && !hiddenNow.has(field.id));
  const pageLayout = intakePageLayout(definition, layout, page.id);
  const visibleLayout = {
    ...pageLayout,
    objects: pageLayout.objects.filter((object) => {
      const name = (object as { fmFieldName?: string }).fmFieldName;
      const field = definition.fields.find((item) => item.fmFieldName === name);
      return !field || (field.kind !== 'file' && !hiddenNow.has(field.id));
    })
  };

  // The page check: the server runs the shared validator over this page alone. It reads no
  // record and writes none - the final submission stays the authoritative check - and it
  // answers with the same errors the final check gives.
  async function checkPage(): Promise<{ valid: boolean; errors: IntakeValidationError[]; checked: boolean }> {
    const failed = { valid: false, checked: false,
      errors: [{ code: 'shape' as const, message: 'This page could not be checked. Try again.' }] };
    try {
      const response = await fetch(`/api/intake/${definition.id}/validate-page`, {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pageId: page.id, values: { ...values, ...relatedValues } }),
        signal: AbortSignal.timeout(10000)
      });
      const result: unknown = await response.json().catch(() => undefined);
      const body = result && typeof result === 'object' ? result as Record<string, unknown> : {};
      if (response.status === 200 && body.valid === true) return { valid: true, checked: true, errors: [] };
      if (response.status === 422) {
        const errors = Array.isArray(body.errors) ? body.errors.flatMap((error) => {
          if (!error || typeof error !== 'object') return [];
          const entry = error as { fieldId?: unknown; code?: unknown; message?: unknown };
          if (typeof entry.message !== 'string') return [];
          return [{ ...(typeof entry.fieldId === 'string' ? { fieldId: entry.fieldId } : {}),
            code: (typeof entry.code === 'string' ? entry.code : 'value') as IntakeValidationError['code'],
            message: entry.message }];
        }) : [];
        if (errors.length) return { valid: false, checked: true, errors };
      }
      // The check did not happen, so the page is not cleared: the visitor stays here and may
      // try again. Nothing was written either way.
      return failed;
    } catch { return failed; }
  }

  function validateCurrentPage(): IntakeValidationError[] {
    // Every answer is in view when the rules decide what is hidden - exactly as at the final
    // submission - while only this page's fields are checked.
    const checked = validateIntakePage(definition, { ...values, ...relatedValues }, page.id);
    return withUnusedSignatures(checked.valid ? [] : checked.errors);
  }

  /** A signature that was drawn but not added yet must not go missing without a word. */
  function withUnusedSignatures(errors: IntakeValidationError[]): IntakeValidationError[] {
    const unused = page.fields.filter((field) => signatureDrafts[field.id] && !hiddenNow.has(field.id));
    return [...errors.filter((error) => !unused.some((field) => field.id === error.fieldId)), ...unused.map((field) => ({
      fieldId: field.id, code: 'value' as const, message: pendingUploads.current.has(field.id)
        ? 'The signature is still being added. Submit again in a moment.' : 'Select “Use this signature” first, or clear the box.' }))];
  }

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy.current || status !== 'editing') return;
    // A multi-page form moves forward one page at a time; the submission is the last page's step.
    if (paged && pageIndex < path.length - 1) {
      // The server has the last word on this page: it runs the same validator the final
      // submission runs, over this page alone. The browser's own check is instant feedback;
      // the server's answer is what decides whether the visitor may move on.
      const pageErrors = validateCurrentPage();
      setErrors(pageErrors);
      if (pageCheckInFlight.current) return;
      pageCheckInFlight.current = true;
      setCheckingPage(true);
      try {
        const verdict = await checkPage();
        // The page moves only when the browser and the server agree it is whole: the server
        // refuses what the browser accepted, and the browser never leaves an answer it knows
        // is wrong. A check that did not happen is not a pass.
        if (!verdict.checked) { setErrors([...pageErrors, ...verdict.errors]);return; }
        if (!verdict.valid) { setErrors(withUnusedSignatures(verdict.errors));return; }
        if (pageErrors.length) { setErrors(pageErrors);return; }
        setErrors([]);
        setCurrentId(path[pageIndex + 1]!.id);
      } finally {
        pageCheckInFlight.current = false;
        setCheckingPage(false);
      }
      return;
    }
    busy.current = true;
    // A hidden field is not part of the submission: the rule chose to leave it out. A page the
    // walk skipped is not part of it either - only what these answers reach is sent, so a
    // skipped page's answers, related rows and staged file tokens never leave the browser.
    const hidden = hiddenFieldIds(definition, values);
    const submitted = {
      ...Object.fromEntries(Object.entries(values).filter(([id]) => !hidden.has(id) && reached.has(id))),
      ...Object.fromEntries(Object.entries(relatedValues).filter(([id]) => reached.has(id)))
    };
    const checked = validateIntakeSubmission(definition, submitted);
    const problems = withUnusedSignatures(checked.valid ? [] : checked.errors);
    if (!checked.valid || problems.length) { busy.current = false; setErrors(problems); return; }
    setErrors([]); setStatus('submitting');
    submissionId.current ??= crypto.randomUUID();
    try { storeAttempt('pending'); }
    catch {
      setErrors([{ code: 'shape', message: 'Your browser cannot save submission safety state. Enable session storage before submitting.' }]);
      busy.current = false;setStatus('editing');return;
    }
    try {
      const response = await fetch(`/api/intake/${definition.id}`, {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: submissionId.current, values: submitted }), signal: AbortSignal.timeout(20000)
      });
      // The private server and route reject these requests before any submission write is attempted.
      if ([400, 401, 403, 404, 413, 415].includes(response.status)) {
        const message = response.status === 401 || response.status === 403
          ? 'The preview refused this request before submission. Keep your values and reopen the private preview before trying again.'
          : response.status === 413 ? 'The submission was not sent because it is too large. Shorten your inputs before trying again.'
            : 'The preview did not accept this request. Keep your values and check the form or reopen the preview before trying again.';
        clearAttempt();setErrors([{ code: 'shape', message }]);busy.current = false;setStatus('editing');return;
      }
      const result: unknown = await response.json();
      const body = result && typeof result === 'object' ? result as Record<string, unknown> : {};
      if (response.status === 201 && body.status === 'accepted' && typeof body.receipt === 'string' && /^[a-z0-9-]{1,80}$/i.test(body.receipt)) {
        // The record is saved whatever the email did: the note says which happened. A file that
        // could not be attached or a follow-up script that failed or timed out is said too: the record stands.
        const shown = published ? undefined : body.email as { subject?: unknown; text?: unknown } | undefined;
        const scriptOutcome = readScriptOutcome(body);
        const failed = { ...(body.emailFailed === true && !shown ? { emailFailed: true as const } : {}),
          ...(body.filesFailed === true ? { filesFailed: true as const } : {}),
          ...(scriptOutcome === 'failed' || scriptOutcome === 'timed_out'
            ? { scriptFailed: true as const, scriptOutcome } : {}) };
        storeAttempt('accepted', body.receipt, failed);
        receiptFocus.current = true;
        setReceipt(body.receipt); setStatus('accepted');
        setShownEmail(shown && typeof shown.subject === 'string' && typeof shown.text === 'string'
          ? { subject: shown.subject, text: shown.text } : undefined);
        setEmailNote(savedNote(failed.emailFailed === true, failed.filesFailed === true, scriptOutcome));
      } else if (response.status === 429) {
        clearAttempt();
        setErrors([{ code: 'value', message: 'This form is receiving too many submissions. Wait a moment and try again.' }]);
        busy.current = false; setStatus('editing');
      } else if (response.status === 503 && body.status === 'unavailable') {
        clearAttempt();
        setErrors([{ code: 'value', message: 'This portal is temporarily unavailable. Try again later.' }]);
        busy.current = false; setStatus('editing');
      } else if ((response.status === 422 && ['invalid', 'rejected'].includes(String(body.status)))
        || (response.status === 503 && body.status === 'capacity')) {
        clearAttempt();if (mode === 'filemaker' && body.status === 'rejected') submissionId.current = undefined;
        setErrors(body.status === 'invalid' && Array.isArray(body.errors) ? body.errors : [{ code: 'value', message: body.status === 'capacity'
          ? mode === 'filemaker' ? 'The submission service reached its safety limit. Keep your values and contact the app operator.' : 'The sample preview reached its limit. Restart the preview to continue.'
          : 'Your submission was refused. Check your answers and try again. If it still fails, contact the form owner.' }]);
        busy.current = false; setStatus('editing');
      } else setStatus('uncertain');
    } catch { setStatus('uncertain'); }
  }

  function focusField(fieldId: string): void {
    const relatedInput = document.getElementById(`related-${fieldId.split('.')[0]}`);
    if (relatedInput) {
      const [groupId, row, inputId] = fieldId.split('.');
      const group = definition.related?.find((item) => item.id === groupId);
      const field = group?.fields.find((item) => item.id === inputId);
      const rowLayout = field && group ? relatedRowLayout(group, Number(row)) : undefined;
      const object = rowLayout?.objects.find((item) => item.type === 'field' && item.fmFieldName === field?.fmFieldName);
      const control = object ? document.getElementById(`field-input-${object.id}`) : relatedInput.querySelector<HTMLElement>('input, select, textarea, button');
      control?.focus();return;
    }
    const field = definition.fields.find((item) => item.id === fieldId);
    const signature = document.getElementById(`signature-${fieldId}`);
    if (signature) { signature.focus();return; }
    const object = layout.objects.find((item) => item.type === 'field' && item.fmFieldName === field?.fmFieldName);
    if (object) document.getElementById(`field-input-${object.id}`)?.focus();
  }
  function focusError(fieldId: string): void {
    const field = definition.fields.find((item) => item.id === fieldId);
    const group = definition.related?.find((item) => item.id === fieldId.split('.')[0]);
    const onPage = path.findIndex((candidate) => candidate.fields.some((item) => item.id === field?.id) || (group && (!definition.pages || group.pageId === candidate.id)));
    if (onPage >= 0 && onPage !== pageIndex) { pendingFocus.current = fieldId;setCurrentId(path[onPage]!.id); }
    else focusField(fieldId);
  }

  const sample = !published && mode === 'sample';
  // The built-in starters share this closing sentence. The preview notice carries it once.
  const description = sample
    ? definition.description.replace(/ This private preview does not contact a FileMaker server\.$/, '')
    : definition.description;
  const sampleList = sample && sampleListHref ? <nav className="portal-shell-nav" aria-label="Sample records">
    <a href={sampleListHref}>Browse sample records</a>
  </nav> : null;
  return <section aria-label={definition.title}>
    <header className="portal-header">
      {definition.branding?.organizationName ? <p className="portal-organization">{definition.branding.organizationName}</p> : null}
      <h1 ref={formHeading} tabIndex={-1}>{definition.title}</h1>
      <p className="portal-description">{description}</p>
      {!published && status !== 'accepted' ? <p className="portal-preview-note" role="note">{mode === 'filemaker' ? 'Live FileMaker submission. Submitting this form creates a real record in the approved FileMaker connection.' : 'Private sample preview. Use invented details. This preview does not contact FileMaker. Duplicate protection lasts until it restarts.'}</p> : null}
      {/* While a submission's outcome is uncertain the page says to keep it open; a refresh
          offer would contradict that, so the notice waits for a definite outcome. A submission
          still in flight has no outcome yet, and a receipt this browser does not keep would be
          thrown away by the very reload the button offers, so both wait as well. */}
      {releaseNotice && !refreshBlocked ? <div className="portal-release" role="status">
        <p>This portal has been updated. Refresh the page to see the latest version.{answersAtRisk ? ' Your answers stay on this page until you refresh.' : ''}</p>
        <button type="button" onClick={refreshPage}>Refresh</button>
      </div> : null}
    </header>
    {errors.length ? <div className="portal-error" ref={summary} role="alert" tabIndex={-1}>
      <h2>Check your submission</h2><ul>{errors.map((error, index) => <li key={index}>
        {error.fieldId ? <button type="button" onClick={() => focusError(error.fieldId!)}>
          {definition.fields.find((field) => field.id === error.fieldId)?.label ?? (() => {
            const [id, row, fieldId] = error.fieldId!.split('.');
            const group = definition.related?.find((item) => item.id === id);
            return group ? row === undefined ? group.label : `${group.label} ${Number(row) + 1}${fieldId ? `: ${group.fields.find((field) => field.id === fieldId)?.label ?? ''}` : ''}` : '';
          })()}: {error.message}
        </button> : error.message}
      </li>)}</ul>
    </div> : null}
    {status !== 'accepted' && (paged || page.title) ? <div className="portal-step">
      {paged ? <>
        <div className="portal-progress" aria-hidden="true"><span style={{ width: `${((pageIndex + 1) / path.length) * 100}%` }} /></div>
        <p aria-live="polite">Page {pageIndex + 1} of {path.length}</p>
      </> : null}
      <h2 tabIndex={-1} ref={heading}>{page.title || `Page ${pageIndex + 1}`}</h2>
      {page.description ? <p>{page.description}</p> : null}
    </div> : null}
    <form className="portal-panel" hidden={status === 'accepted'} noValidate onSubmit={submit} aria-busy={status === 'submitting' || checkingPage}>
      <fieldset disabled={locked} className="portal-fields">
        <legend className="portal-sr-only">Submission details</legend>
        <div ref={canvasHost} style={{ width: '100%' }}>
          <LayoutContainer layout={visibleLayout} mode="runtime" runtimeData={{ creating: true, editing: !locked,
            viewport: { width, height: pageLayout.canvas.height },
            fieldErrors: Object.fromEntries(errors.flatMap((error) => {
              const field = definition.fields.find((item) => item.id === error.fieldId);
              return field ? [[field.fmFieldName, error.message]] : [];
            })),
            fieldValues: Object.fromEntries(definition.fields.map((field) => [field.fmFieldName, values[field.id] ?? ''])),
            onFieldChange: (name, value) => {
              const field = definition.fields.find((item) => item.fmFieldName === name);
              if (field && !busy.current) setValues((current) => ({ ...current, [field.id]: String(value) }));
            }
          }} />
        </div>
      </fieldset>
      {fileFields.map((field) => field.signature ? <SignatureField key={`${field.id}-${round}`} id={field.id} label={field.label}
        required={field.required} helpText={field.helpText} image={uploads[field.id]} disabled={locked}
        onUse={(file, image) => upload(field, file, image)}
        onChange={() => {
          setUploads((current) => ({ ...current, [field.id]: undefined }));
          setValues((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== field.id)));
        }}
        onEdit={() => pendingUploads.current.delete(field.id)}
        draft={signatureDrafts[field.id]} onDraft={(draft) => keepDraft(field.id, draft)} />
      : <p className="portal-file" key={`${field.id}-${round}`}>
        <label>{field.label}{field.required ? ' *' : ''}
          <input type="file" disabled={locked} onChange={(event) => void upload(field, event.target.files?.[0])} />
        </label>
        {uploads[field.id] ? <span role="status"> {uploads[field.id]} is ready to submit.</span> : null}
      </p>)}
      {(definition.related ?? []).filter((group) => !definition.pages || group.pageId === page.id).map((group) => {
        const rows = relatedValues[group.id] ?? [];
        return <fieldset className="portal-related" key={group.id} id={`related-${group.id}`} disabled={locked}>
          <legend>{group.label}</legend>
          {group.helpText ? <p>{group.helpText}</p> : null}
          {errors.filter((error) => error.fieldId === group.id).map((error, index) => <p key={index} role="alert">{error.message}</p>)}
          {rows.map((row, rowIndex) => {
            const rowHasValues = group.fields.some((field) => field.kind === 'select' ? Boolean(row[field.id]) : Boolean(row[field.id]?.trim()));
            const rowLayout = relatedRowLayout(group, rowIndex, rowHasValues);
            return <div className="portal-related-row" key={rowIndex} id={`related-${group.id}.${rowIndex}`}>
              <p>{group.label} {rowIndex + 1}</p>
              <div style={{ overflow: 'visible', width: '100%' }}>
                <LayoutContainer layout={rowLayout} mode="runtime" runtimeData={{ creating: true, editing: !locked,
                  viewport: { width, height: rowLayout.canvas.height },
                  fieldValues: Object.fromEntries(group.fields.map((field) => [field.fmFieldName, row[field.id] ?? ''])),
                  fieldErrors: Object.fromEntries(group.fields.flatMap((field) => {
                    const error = errors.find((item) => item.fieldId === `${group.id}.${rowIndex}.${field.id}`);
                    return error ? [[field.fmFieldName, error.message]] : [];
                  })),
                  onFieldChange: (name, value) => {
                    const field = group.fields.find((item) => item.fmFieldName === name);
                    if (field && !busy.current) setRelatedValues((current) => ({ ...current, [group.id]: current[group.id].map((item, index) => index === rowIndex ? { ...item, [field.id]: String(value) } : item) }));
                  }
                }} />
              </div>
              <button type="button" aria-label={`Remove ${group.label} row ${rowIndex + 1}`} disabled={rows.length <= group.minRows}
                onClick={() => { relatedFocus.current = group.id;setRelatedValues((current) => ({ ...current, [group.id]: current[group.id].filter((_, index) => index !== rowIndex) }));setErrors([]); }}>Remove</button>
            </div>;
          })}
          <button type="button" aria-label={`Add another ${group.label} row`} disabled={rows.length >= group.maxRows} onClick={() => { relatedFocus.current = `${group.id}.${rows.length}.${group.fields[0]!.id}`;setRelatedValues((current) => ({ ...current, [group.id]: [...current[group.id], {}] })); }}>Add another</button>
        </fieldset>;
      })}
      <div className="portal-actions">
        {paged && pageIndex > 0 ? <button type="button" disabled={locked} onClick={() => { setErrors([]); setCurrentId(path[pageIndex - 1]!.id); }}>Back</button> : null}
        <button type="submit" disabled={locked}>{status === 'submitting' ? 'Submitting…'
          : paged && pageIndex < path.length - 1 ? checkingPage ? 'Checking…' : 'Next'
            : mode === 'filemaker' && definition.submitLabel === 'Register with sample data' ? 'Register' : definition.submitLabel}</button>
      </div>
    </form>
    {status === 'accepted' ? <section className="portal-panel portal-receipt">
      <h2 ref={receiptHeading} tabIndex={-1} aria-describedby={receiptDescription}>
        {sample ? 'Sample submission received' : 'Submission received'}
      </h2>
      <div id={receiptDescription}>
        <p>{!published && mode === 'filemaker' ? 'Submission saved to FileMaker.' : definition.successMessage}</p>
        <p className="portal-reference"><strong>Reference:</strong> {receipt}</p>
      </div>
      {emailNote ? <p className="portal-preview-note" role="note">{emailNote}</p> : null}
      {shownEmail ? <section className="portal-email-preview" aria-label="The confirmation email">
        <h3>The confirmation email (not sent)</h3>
        <p><strong>Subject:</strong> {shownEmail.subject}</p>
        <pre>{shownEmail.text}</pre>
      </section> : null}
      {mode === 'filemaker' ? <button type="button" onClick={startAnother}>
        {definition.id === 'event-registration' ? 'Register another attendee' : 'Submit another'}
      </button> : null}
      {sampleList}
    </section> : sampleList}
    <div className="portal-outcome" role="status" aria-live="polite">
      {status === 'uncertain' ? <p>{published
        ? 'We could not confirm whether your submission was saved. Contact the organisation before submitting again.'
        : mode === 'filemaker'
        ? 'The submission outcome is uncertain. Keep this page open and ask the app operator to check FileMaker before submitting again. A record may already exist. Nothing was retried automatically.'
        : 'The submission outcome is uncertain. Keep this page open. This sample has no outcome lookup; reloading or restarting the preview loses duplicate protection and resubmitting could create another submission. Nothing was retried automatically.'}</p> : null}
    </div>
  </section>;
}
