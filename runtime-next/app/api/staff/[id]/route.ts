// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
import type { NextRequest } from 'next/server';
import { previewIntakes } from '../../../../lib/intake-registry';
import { deployConfigError, deployMode, previewHostAllowed, previewSessionAllowed, sameOrigin } from '../../../../lib/preview-security';
import {
  cancelStaffCode,
  clearStaffSessionCookie,
  issueStaffCode,
  issueStaffSession,
  normaliseStaffAddress,
  redeemStaffCode,
  recordStaffCodeFailure,
  recordStaffCodeGuess,
  recordStaffCodeRequest,
  revokeStaffSession,
  staffToken,
  recordStaffSignInFailure,
  staffIdentityFor,
  staffPasswordAccepted,
  staffSessionCookie,
  staffAccounts,
  type StaffAccount,
  type StaffCodeIssue,
  staffAccountForEmail,
  staffCodeGuessAllowed,
  staffCodeRequestAllowed,
  staffCodeWait,
  staffEmailSignInEnabled,
  staffSignInScope,
  staffSignInWait
} from '../../../../lib/staff-session';
import { sendMail, type MailConfig } from '../../../../lib/mail';
import { allowsStaffChanges, buildStaffCalendar, buildStaffTimeline, canAccessStaffView, isIsoDay, lockedStaffFields, parseStaffCalendarMove, parseStaffDashboardFilter, planStaffCalendarMove, staffEditDefinition, summarizeStaffDashboard, validateIntakeSubmission, validateStaffCell } from '@fmweb/shared';
import { loadStaffWorkspaces, staffViewAccess } from '../../../../lib/staff-workspaces';
import { dataApiConfig } from '../../../../lib/filemaker-data-api';
import { deployStaffCalendar, deployStaffDashboard, deployStaffEdit, deployStaffGet, deployStaffList, deployStaffTimeline, staffDeleteRefusal } from '../../../../lib/filemaker-deploy';
import { forgetPortalRecords } from '../../../../lib/portal-source';
import {
  staffCalendar,
  staffCsvHeader,
  staffCsvRow,
  staffDashboard,
  staffEditCell,
  staffTimeline,
  staffEditRecord,
  staffGetRecord,
  staffMoveEvent,
  staffList,
  type StaffHandoffResult
} from '../../../../lib/filemaker-staff-adapter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (value: object, status: number, headers: Record<string, string> = {}) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

/** The published form, as the registry holds it. */
type StaffExample = NonNullable<Awaited<ReturnType<typeof previewIntakes.load>>>;

/**
 * The time the mail may take before the send is given up on. The answer has gone out long
 * before, and the send must not keep the process busy forever when a relay never answers.
 */
const CODE_MAIL_TIMEOUT_MS = 10_000;

/**
 * Give a promise its own time limit: after it the work is abandoned, not waited for. The
 * signal is the way the work is told to stop: the transport closes its connection, so a mail
 * that would go out with a code that is no longer valid cannot go out at all.
 */
async function withTimeout(work: (signal: AbortSignal) => Promise<unknown>, ms: number): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('The mail relay did not answer in time.'));
        }, ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Send the code after the answer has gone out. The relay's speed can no longer show which
 * addresses are staff accounts: the answer is the same for every address and it does not wait
 * for the mail. The send has its own time limit: when the limit passes the transport closes
 * its connection, so a mail with a code that is no longer valid cannot go out afterwards. A
 * failure is caught, and the log line holds neither the address, nor the code, nor a token.
 */
async function sendStaffCodeInTheBackground(account: StaffAccount, issue: StaffCodeIssue): Promise<void> {
  const mail = staffMailConfig();
  try {
    await withTimeout(
      (signal) => sendMail(
        mail,
        { to: issue.address, subject: 'Your staff sign-in code', text: staffCodeMailText(issue.code), from: mail.from },
        undefined,
        { signal }
      ),
      CODE_MAIL_TIMEOUT_MS
    );
  } catch {
    // The mail did not go out. The answer stays the one an address that names no account
    // gets, so the caller learns nothing about which addresses are staff accounts, and the
    // code that never went out does not work either.
    cancelStaffCode(account, issue.code);
    console.error('fmweb: The staff sign-in code could not be sent. Check the mail settings on the host.');
  }
}

/** The mail settings of the host: the same relay the confirmation email uses. */
function staffMailConfig(): MailConfig {
  const url = (process.env.FMWEB_MAIL_SMTP_URL ?? '').trim();
  const from = (process.env.FMWEB_MAIL_FROM ?? '').trim();
  const ca = (process.env.FMWEB_MAIL_CA ?? '').trim();
  return {
    url,
    user: process.env.FMWEB_MAIL_USER,
    password: process.env.FMWEB_MAIL_PASSWORD,
    from,
    ...(ca ? { tls: { ca } } : {})
  };
}

/** The message the code travels in. It carries the code and nothing about the account. */
function staffCodeMailText(code: string): string {
  return [
    'Your staff sign-in code is ' + code + '.',
    '',
    'It is good for ten minutes and works once. If you did not ask for it, ignore this',
    'message: nothing has changed.'
  ].join('\n');
}

/** The staff screens are the second gate: the preview session gets you in, this gets you reviewed. */
function gate(request: NextRequest, post: boolean): Response | undefined {
  if (!previewHostAllowed(request)) return reply({ error: 'Preview Host is not allowed.' }, 403);
  if (!previewSessionAllowed(request)) return reply({ error: 'Preview session is required.' }, 401);
  // A state-changing POST must come from the page; a same-origin download link carries no
  // Origin header at all, so the GET export trusts its two cookies and the Host check above.
  if (post && !sameOrigin(request)) return reply({ error: 'Origin is not allowed.' }, 403);
  return undefined;
}

/**
 * The body a successful sign-in answers with: the form's fields and the account's rights. A
 * password and a code answer with the same body.
 */
function staffSignInBody(example: StaffExample, signedIn: StaffAccount): Record<string, unknown> {
  const fields = example.definition.fields.map(({ id, fmFieldName, label, kind, required, maxLength, options, display, showWhen, readOnly, signature }) => ({
    id, fmFieldName, label, kind, required, maxLength, display, showWhen, readOnly, signature, options: options ?? []
  }));
  // The cookie carries a random token the server holds: sign-out revokes it, a rotation of
  // the account's secret retires it, and the account's role travels with the session.
  // The grid travels with the form: the author's selected columns and whether this account
  // may write them, so the browser renders cells read-only that the server also refuses.
  const grid = example.definition.staffGrid;
  const dashboardConfig = example.definition.staffDashboard;
  const sumField = dashboardConfig && example.definition.fields.find((field) => field.id === dashboardConfig.sumFieldId);
  const groupField = dashboardConfig && example.definition.fields.find((field) => field.id === dashboardConfig.groupFieldId);
  const filterField = dashboardConfig?.filterFieldId
    ? example.definition.fields.find((field) => field.id === dashboardConfig.filterFieldId)
    : undefined;
  const dashboard = dashboardConfig && sumField && groupField ? {
    sumFieldId: sumField.id,
    groupFieldId: groupField.id,
    ...(filterField ? { filterFieldId: filterField.id } : {}),
    sumLabel: sumField.label,
    groupLabel: groupField.label,
    ...(filterField ? { filterLabel: filterField.label, filterMaxLength: filterField.maxLength } : {})
  } : undefined;
  const timelineConfig = example.definition.staffTimeline;
  const labelField = timelineConfig && example.definition.fields.find((field) => field.id === timelineConfig.labelFieldId);
  const startField = timelineConfig && example.definition.fields.find((field) => field.id === timelineConfig.startFieldId);
  const endField = timelineConfig && example.definition.fields.find((field) => field.id === timelineConfig.endFieldId);
  const timeline = timelineConfig && labelField && startField && endField ? {
    labelFieldId: labelField.id,
    startFieldId: startField.id,
    endFieldId: endField.id,
    labelLabel: labelField.label,
    startLabel: startField.label,
    endLabel: endField.label
  } : undefined;
  const calendarConfig = example.definition.staffCalendar;
  const calendarLabelField = calendarConfig && example.definition.fields.find((field) => field.id === calendarConfig.labelFieldId);
  const calendarStartField = calendarConfig && example.definition.fields.find((field) => field.id === calendarConfig.startFieldId);
  const calendarEndField = calendarConfig?.endFieldId
    ? example.definition.fields.find((field) => field.id === calendarConfig.endFieldId)
    : undefined;
  const calendar = calendarConfig
    && calendarLabelField && calendarLabelField.kind !== 'file'
    && calendarStartField && calendarStartField.kind === 'date'
    && (calendarConfig.endFieldId === undefined
      || (calendarEndField && calendarEndField.kind === 'date' && calendarEndField.id !== calendarStartField.id))
    ? {
        labelFieldId: calendarLabelField.id,
        startFieldId: calendarStartField.id,
        ...(calendarEndField ? { endFieldId: calendarEndField.id, endLabel: calendarEndField.label } : {}),
        labelLabel: calendarLabelField.label,
        startLabel: calendarStartField.label
      }
    : undefined;
  return {
    status: 'ok', fields,
    ...(grid ? { grid: { columns: grid.columns } } : {}),
    ...(dashboard ? { dashboard } : {}),
    ...(timeline ? { timeline } : {}),
    ...(calendar ? { calendar } : {}),
    canEdit: signedIn.role === 'edit' && allowsStaffChanges(example.definition),
    ...(example.definition.related?.length ? { related: example.definition.related.map((group) => ({ id: group.id, label: group.label, fields: group.fields.map((field) => ({ id: field.id, label: field.label })) })) } : {})
  };

}

/**
 * The workspace grant and the session cookie: the same for a password and for a code, so a
 * code resolves to the account, the role and the view the password would have given.
 */
async function staffSignInResponse(example: StaffExample, id: string, signedIn: StaffAccount): Promise<Response> {
  // A workspace restriction also gates sign-in, so an ungranted account never receives the
  // restricted view's field list or editor settings.
  const workspaces = await loadStaffWorkspaces();
  if (workspaces.status === 'invalid') return reply({ error: 'Staff review is temporarily unavailable.' }, 503);
  if (!canAccessStaffView(workspaces.manifest, signedIn.name, id)) {
    return reply({ error: 'This account does not have access to this staff view.' }, 403);
  }

  return reply(staffSignInBody(example, signedIn), 200, { 'Set-Cookie': staffSessionCookie(issueStaffSession(signedIn), deployMode()) });
}
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const configError = deployConfigError();
  if (configError) return reply({ error: configError }, 503);
  const refused = gate(request, true);
  if (refused) return refused;
  const { id } = await context.params;
  const example = await previewIntakes.load(id);
  if (!example) return reply({ error: 'Unknown or invalid form.' }, 404);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return reply({ error: 'Use a JSON request.' }, 415);
  let body = '';
  const reader = request.body?.getReader();
  try {
    if (reader) {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let length = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 131072) { await reader.cancel().catch(() => undefined); return reply({ error: 'Request is too large.' }, 413); }
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    }
    const input: unknown = JSON.parse(body);
    if (!input || typeof input !== 'object' || Array.isArray(input)) return reply({ error: 'Invalid request.' }, 400);
    const payload = input as Record<string, unknown>;
    const accounts = staffAccounts();
    if (!accounts.length) return reply({ error: 'Staff review is not enabled for this preview.' }, 503);

    if (payload.action === 'signIn') {
      if (Object.keys(payload).some((key) => !['action', 'password'].includes(key)) || typeof payload.password !== 'string') {
        return reply({ error: 'Invalid request.' }, 400);
      }
      // Repeated guesses are held off across the deployment, whatever account they aim at: the
      // passwords may be human-chosen, and this surface is the one a deployed portal puts on the
      // internet. The tradeoff is honest - a wrong-guess flood can hold the sign-in off until the
      // window clears - and the deployment guide says so.
      const scope = staffSignInScope('staff');
      const wait = staffSignInWait(scope);
      if (wait > 0) return reply({ error: 'Too many sign-in attempts. Try again shortly.' }, 429, { 'Retry-After': String(wait) });
      // Every account is compared, matched or not: the one that accepts is not given away by
      // stopping early.
      let signedIn: StaffAccount | undefined;
      for (const account of accounts) {
        if (staffPasswordAccepted(payload.password, account.secret)) signedIn = account;
      }
      if (!signedIn) {
        recordStaffSignInFailure(scope);
        return reply({ error: 'That staff password is not accepted.' }, 401);
      }
      // The password and the code answer with the same body and the same session.
      return staffSignInResponse(example, id, signedIn);
    }

    // Sign-in by code. One path for every address: an address that names a staff account,
    // an address that names none and an address whose account was removed are counted the
    // same way and get the same answers. The account is only looked up to see whether a code
    // may be redeemed, never to count anything.
    if (payload.action === 'requestCode') {
      if (Object.keys(payload).some((key) => !['action', 'email'].includes(key)) || typeof payload.email !== 'string') {
        return reply({ error: 'Invalid request.' }, 400);
      }
      if (!staffEmailSignInEnabled()) return reply({ error: 'Sign-in by code is not enabled on this deployment.' }, 403);
      const asked = normaliseStaffAddress(payload.email);
      // Every address is counted the same way: the limit is one per address, and an address
      // that names no account is counted in it as well.
      if (!staffCodeRequestAllowed(asked)) {
        return reply({ error: 'Too many sign-in codes were asked for. Try again shortly.' }, 429);
      }
      recordStaffCodeRequest(asked);
      const account = staffAccountForEmail(asked, accounts);
      if (account) {
        const issue = issueStaffCode(account);
        // The mail goes out after the answer, under its own time limit: the answer must not
        // wait for the relay, or a slow relay would say which addresses are staff accounts.
        void sendStaffCodeInTheBackground(account, issue);
      }
      // The answer is the same for every address, known or not, and it does not wait for the
      // mail: the relay is not part of how long the answer takes.
      return reply({ status: 'ok', message: 'If that address belongs to a staff account, a sign-in code is on its way.' }, 202);
    }

    if (payload.action === 'signInWithCode') {
      if (Object.keys(payload).some((key) => !['action', 'email', 'code'].includes(key))
        || typeof payload.email !== 'string' || typeof payload.code !== 'string') {
        return reply({ error: 'Invalid request.' }, 400);
      }
      if (!staffEmailSignInEnabled()) return reply({ error: 'Sign-in by code is not enabled on this deployment.' }, 403);
      const asked = normaliseStaffAddress(payload.email);
      // The same counters and the same limits for every address: the code path's own hold-off,
      // one scope per address, and the day's allowance for that address. An address that names
      // no account is counted in them exactly like one that does, so the answers stay alike.
      const wait = staffCodeWait(asked);
      if (wait > 0) return reply({ error: 'Too many sign-in attempts. Try again shortly.' }, 429, { 'Retry-After': String(wait) });
      // The day's wrong guesses are counted for the address, across every code it was sent: a
      // new code does not give the guesses back.
      if (!staffCodeGuessAllowed(asked)) {
        return reply({ error: 'Too many sign-in attempts. Try again later today.' }, 429);
      }
      // The code is redeemed only when the address names an account. An address that names none
      // is refused the way a wrong code is refused: the answer says nothing about which
      // addresses are staff accounts.
      const account = staffAccountForEmail(asked, accounts);
      if (!account || !redeemStaffCode(account, payload.code)) {
        // The refusal is counted the same way for every address.
        recordStaffCodeGuess(asked);
        recordStaffCodeFailure(asked);
        return reply({ error: 'That sign-in code is not accepted.' }, 401);
      }
      // The account, its role and its view are the ones the password would have given.
      return staffSignInResponse(example, id, account);
    }

    if (payload.action === 'signOut') {
      revokeStaffSession(staffToken(request));
      return reply({ status: 'ok' }, 200, { 'Set-Cookie': clearStaffSessionCookie(deployMode()) });
    }

    const identity = staffIdentityFor(request, accounts);
    if (!identity) return reply({ error: 'Staff sign-in is required.' }, 401);
    // Every staff action (list, detail, edit, cell, dashboard) checks the current workspace grant
    // on each request; a grant never widens the account's role, checked below as before.
    const access = await staffViewAccess(request, id, accounts);
    if (access.status === 'invalid') return reply({ error: 'Staff review is temporarily unavailable.' }, 503);
    if (access.status !== 'ok') return reply({ error: 'This account does not have access to this staff view.' }, 403);
    const deployment = dataApiConfig();
    const layout = example.layout.fmLayoutName;
    const fields = example.definition.fields;
    let result: StaffHandoffResult;
    if (deployment && !layout) return reply({ error: 'This form has no FileMaker layout to review.' }, 503);
    if (payload.action === 'list' && Object.keys(payload).length === 1) {
      const gridColumns = (example.definition.staffGrid?.columns ?? [])
        .filter((name) => !fields.some((field) => field.fmFieldName === name))
        .map((fmFieldName) => ({ fmFieldName }));
      result = deployment
        ? await deployStaffList(deployment, layout!, [...fields, ...gridColumns]) as StaffHandoffResult
        : await staffList(id);
    } else if (payload.action === 'get' && Object.keys(payload).length === 2 && typeof payload.recordId === 'string') {
      result = deployment
        ? await deployStaffGet(deployment, layout!, fields, payload.recordId, undefined, example.definition) as StaffHandoffResult
        : await staffGetRecord(id, payload.recordId);
    } else if (payload.action === 'dashboard'
      && Object.keys(payload).every((key) => key === 'action' || key === 'filter')
      && (payload.filter === undefined || typeof payload.filter === 'string')) {
      // Only aggregates leave the server: the complete authorized read stays here.
      const dashboard = example.definition.staffDashboard;
      const sum = dashboard && fields.find((field) => field.id === dashboard.sumFieldId);
      const group = dashboard && fields.find((field) => field.id === dashboard.groupFieldId);
      const filterField = dashboard?.filterFieldId ? fields.find((field) => field.id === dashboard.filterFieldId) : undefined;
      if (!dashboard || !sum || sum.kind !== 'number' || !group || group.kind === 'file'
        || (dashboard.filterFieldId !== undefined && (!filterField || filterField.kind === 'file'))) {
        return reply({ error: 'This form has no staff dashboard.' }, 404);
      }
      const parsedFilter = parseStaffDashboardFilter(payload.filter, filterField?.maxLength);
      if (!parsedFilter.ok) {
        return reply({ status: 'invalid', errors: [{ ...(filterField ? { fieldId: filterField.id } : {}), message: parsedFilter.message }] }, 422);
      }
      if (deployment) {
        const requested = [...new Set([sum, group, ...(filterField ? [filterField] : [])].map((field) => field.fmFieldName))]
          .map((fmFieldName) => ({ fmFieldName }));
        const read = await deployStaffDashboard(deployment, layout!, requested);
        if (read.status !== 'ok') return reply({ status: 'unavailable' }, 200);
        if (!read.complete) {
          return reply({ status: 'unavailable', ...(read.foundCount !== undefined ? { foundCount: read.foundCount } : {}) }, 200);
        }
        const summary = summarizeStaffDashboard(read.rows, {
          sumField: sum.fmFieldName,
          groupField: group.fmFieldName,
          ...(parsedFilter.equals !== undefined && filterField
            ? { filter: { field: filterField.fmFieldName, equals: parsedFilter.equals } }
            : {})
        });
        // A sum that cannot be represented is no figure at all: the dashboard reports unavailable,
        // the way the preview path does when the figures cannot be vouched for.
        if (summary.total === null || summary.groups.some((group) => group.total === null)) {
          return reply({ status: 'unavailable' }, 200);
        }
        return reply({ status: 'ok', summary }, 200);
      }
      const handoff = await staffDashboard(id, parsedFilter.equals);
      if (handoff.status === 'uncertain' || handoff.status === 'too-large') return reply({ status: 'unavailable' }, 200);
      result = handoff;
    } else if (payload.action === 'timeline'
      && Object.keys(payload).every((key) => key === 'action' || key === 'anchorDay' || key === 'scale')) {
      const timeline = example.definition.staffTimeline;
      const label = timeline && fields.find((field) => field.id === timeline.labelFieldId);
      const start = timeline && fields.find((field) => field.id === timeline.startFieldId);
      const end = timeline && fields.find((field) => field.id === timeline.endFieldId);
      if (!timeline || !label || label.kind === 'file' || !start || start.kind !== 'date'
        || !end || end.kind !== 'date' || end.id === start.id) {
        return reply({ error: 'This form has no staff timeline.' }, 404);
      }
      const scale = payload.scale === undefined ? 'month' : payload.scale;
      const anchorDay = payload.anchorDay;
      if ((scale !== 'week' && scale !== 'month')
        || (anchorDay !== undefined && (typeof anchorDay !== 'string' || !isIsoDay(anchorDay)))) {
        return reply({ status: 'invalid', errors: [{ message: 'Use a week or month scale and a real YYYY-MM-DD anchor day.' }] }, 422);
      }
      const query = { labelField: label.fmFieldName, startField: start.fmFieldName, endField: end.fmFieldName };
      if (deployment) {
        const requested = [...new Set([label, start, end].map((field) => field.fmFieldName))]
          .map((fmFieldName) => ({ fmFieldName }));
        const read = await deployStaffTimeline(deployment, layout!, requested);
        if (read.status !== 'ok') return reply({ status: 'unavailable' }, 200);
        if (!read.complete) {
          return reply({ status: 'unavailable', ...(read.foundCount !== undefined ? { foundCount: read.foundCount } : {}) }, 200);
        }
        return reply({
          status: 'ok',
          timeline: buildStaffTimeline(read.rows, query, {
            scale,
            ...(typeof anchorDay === 'string' ? { anchorDay } : {})
          })
        }, 200);
      }
      const timelineHandoff = await staffTimeline(id, {
        scale,
        ...(typeof anchorDay === 'string' ? { anchorDay } : {})
      });
      if (timelineHandoff.status === 'uncertain' || timelineHandoff.status === 'too-large') {
        return reply({ status: 'unavailable' }, 200);
      }
      result = timelineHandoff;
    } else if (payload.action === 'calendar'
      && Object.keys(payload).every((key) => key === 'action' || key === 'monthAnchor')) {
      const calendarConfig = example.definition.staffCalendar;
      const labelField = calendarConfig && fields.find((field) => field.id === calendarConfig.labelFieldId);
      const startField = calendarConfig && fields.find((field) => field.id === calendarConfig.startFieldId);
      const endField = calendarConfig?.endFieldId
        ? fields.find((field) => field.id === calendarConfig.endFieldId)
        : undefined;
      if (!calendarConfig
        || !labelField || labelField.kind === 'file'
        || !startField || startField.kind !== 'date'
        || (calendarConfig.endFieldId !== undefined
          && (!endField || endField.kind !== 'date' || endField.id === startField.id))) {
        return reply({ error: 'This form has no staff calendar.' }, 404);
      }
      const monthAnchor = payload.monthAnchor;
      if (monthAnchor !== undefined && (typeof monthAnchor !== 'string' || !isIsoDay(monthAnchor))) {
        return reply({ status: 'invalid', errors: [{ message: 'Use a real YYYY-MM-DD month anchor day.' }] }, 422);
      }
      const query = {
        labelField: labelField.fmFieldName,
        startField: startField.fmFieldName,
        ...(endField ? { endField: endField.fmFieldName } : {})
      };
      if (deployment) {
        const requested = [...new Set([labelField, startField, ...(endField ? [endField] : [])].map((field) => field.fmFieldName))]
          .map((fmFieldName) => ({ fmFieldName }));
        const read = await deployStaffCalendar(deployment, layout!, requested);
        if (read.status !== 'ok') return reply({ status: 'unavailable' }, 200);
        if (!read.complete) {
          return reply({ status: 'unavailable', ...(read.foundCount !== undefined ? { foundCount: read.foundCount } : {}) }, 200);
        }
        return reply({
          status: 'ok',
          calendar: buildStaffCalendar(read.rows, query, {
            ...(typeof monthAnchor === 'string' ? { monthAnchor } : {})
          })
        }, 200);
      }
      const calendarHandoff = await staffCalendar(id, {
        ...(typeof monthAnchor === 'string' ? { monthAnchor } : {})
      });
      if (calendarHandoff.status === 'uncertain' || calendarHandoff.status === 'too-large') {
        return reply({ status: 'unavailable' }, 200);
      }
      result = calendarHandoff;
    } else if ((payload.action === 'edit' || payload.action === 'editCell' || payload.action === 'moveEvent') && !allowsStaffChanges(example.definition)) {
      return reply({ error: 'These records can be read but not changed here.' }, 403);
    } else if ((payload.action === 'edit' || payload.action === 'editCell' || payload.action === 'moveEvent') && identity.role !== 'edit') {
      // A view-only account reads the records and changes nothing: in a deployment every
      // write goes through here and this is where it is refused, whole record or one cell.
      // (The private preview has the developer's own bridge as a second surface - the
      // developer's, not a staff member's.)
      return reply({ error: 'This account can read the records but not change them.' }, 403);
    } else if (payload.action === 'edit' && Object.keys(payload).length === 4
      && typeof payload.recordId === 'string' && typeof payload.modId === 'string'
      && payload.values && typeof payload.values === 'object' && !Array.isArray(payload.values)) {
      if (deployment) {
        // The deployment writes with its own account: the form's validation runs here, where
        // there is no extension to run it. In the preview the extension validates the same way.
        // A read-only rule is decided against what the record holds and what the edit proposes,
        // both read here: neither the stored values nor the version are taken from the client.
        const stored = await deployStaffGet(deployment, layout!, fields, payload.recordId, undefined, example.definition);
        if (stored.status !== 'ok') {
          return stored.status === 'invalid'
            ? reply({ status: 'invalid', errors: [{ message: 'This record no longer exists. Return to the list to see the remaining records.' }] }, 422)
            : reply({ status: stored.status }, 409);
        }
        if (!stored.record.modId && fields.some((field) => field.readOnly)) return reply({ status: 'uncertain' }, 409);
        if (stored.record.modId !== undefined && stored.record.modId !== payload.modId) {
          return reply({ status: 'conflict' }, 409);
        }
        const checked = validateIntakeSubmission(staffEditDefinition(example.definition), payload.values, new Date(), stored.record.values);
        if (!checked.valid) return reply({ status: 'invalid', errors: checked.errors }, 422);
        const locked = lockedStaffFields(example.definition, stored.record.values, checked.fieldData);
        if (locked.length) {
          return reply({ status: 'invalid', errors: locked.map((field) => ({ fieldId: field.id, message: `${field.label} is read-only while another answer is set as it is. Reload the record to see its current values.` })) }, 422);
        }
        // An unchanged locked value is left out of the patch: the write never carries it.
        const patch: Record<string, string | number> = { ...checked.fieldData };
        for (const field of example.definition.fields) {
          if (!field.readOnly) continue;
          if (String(patch[field.fmFieldName] ?? '') === String(stored.record.values[field.fmFieldName] ?? '')) delete patch[field.fmFieldName];
        }
        // Nothing left to write (every sent field was an unchanged locked value): a no-op.
        if (Object.keys(patch).length === 0) return reply({ status: 'ok' }, 200);
        result = await deployStaffEdit(deployment, layout!, payload.recordId, payload.modId, patch) as StaffHandoffResult;
      } else {
        result = await staffEditRecord(id, payload.recordId, payload.modId, payload.values);
      }
      if (result.status === 'ok') forgetPortalRecords(id);
    } else if (payload.action === 'editCell' && Object.keys(payload).length === 5
      && typeof payload.recordId === 'string' && typeof payload.modId === 'string'
      && typeof payload.fieldId === 'string' && typeof payload.value === 'string') {
      // One cell, one field: the author's selected columns are the allowlist, the field's own
      // rules decide the value, and only that field travels - never the summary values of the
      // row, never a display-clipped neighbour. The record's version goes with it, so a record
      // that changed underneath is refused instead of overwritten, exactly like the edit above.
      const cell = validateStaffCell(example.definition, payload.fieldId, payload.value);
      if (!cell.editable) return reply({ error: 'This cell is not editable through the grid.' }, 403);
      if (!cell.valid) return reply({ status: 'invalid', errors: cell.errors }, 422);
      if (deployment) {
        if (fields.some((field) => field.readOnly)) {
          const stored = await deployStaffGet(deployment, layout!, fields, payload.recordId, undefined, example.definition);
          if (stored.status !== 'ok' || !stored.record.modId) return reply({ status: 'uncertain' }, 409);
          if (stored.record.modId !== payload.modId) return reply({ status: 'conflict' }, 409);
          if (lockedStaffFields(example.definition, stored.record.values, cell.fieldData).length) {
            return reply({ status: 'invalid', errors: [{ fieldId: payload.fieldId, message: 'This cell is read-only.' }] }, 422);
          }
        }
        result = await deployStaffEdit(deployment, layout!, payload.recordId, payload.modId, cell.fieldData) as StaffHandoffResult;
      } else {
        // The preview's bridge is the extension: it owns the write there and checks the cell
        // against the same published config, so the field travels by name and nothing else.
        result = await staffEditCell(id, payload.recordId, payload.modId, payload.fieldId, payload.value);
      }
      if (result.status === 'ok') forgetPortalRecords(id);
    } else if (payload.action === 'moveEvent' && Object.keys(payload).length === 5 && typeof payload.recordId === 'string') {
      // The browser says which event it showed and in which direction it goes. The dates to write
      // are worked out here from the stored record, and nothing but those dates is written.
      if (!example.definition.staffCalendar) return reply({ error: 'This form has no staff calendar.' }, 404);
      const move = parseStaffCalendarMove(payload);
      if (!move) return reply({ error: 'Invalid request.' }, 400);
      if (deployment) {
        const stored = await deployStaffGet(deployment, layout!, fields, payload.recordId, undefined, example.definition);
        if (stored.status === 'invalid') {
          return reply({ status: 'invalid', errors: [{ message: 'This record no longer exists. Reload the calendar.' }] }, 422);
        }
        if (stored.status !== 'ok' || !stored.record.modId) {
          return reply({ status: 'invalid', errors: [{ message: 'The record could not be read, so nothing was moved. Try again.' }] }, 422);
        }
        const plan = planStaffCalendarMove(example.definition, stored.record.values, move);
        if (plan.status === 'conflict') return reply({ status: 'conflict' }, 409);
        if (plan.status === 'invalid') return reply(plan, 422);
        result = await deployStaffEdit(deployment, layout!, payload.recordId, stored.record.modId, plan.fieldData) as StaffHandoffResult;
      } else {
        result = await staffMoveEvent(id, payload.recordId, move);
      }
      if (result.status === 'ok') forgetPortalRecords(id);
    } else if (payload.action === 'delete') {
      // (#809) Deletion is deny-by-default and this template ships no upstream delete at all
      // (docs/ADR/ADR-0006): the gate names the unmet part of the contract and the refusal
      // goes out before any adapter could run, so a delete never reaches FileMaker. The
      // fallback only stands when every contract condition holds, which this template cannot.
      const refusal = staffDeleteRefusal({
        role: identity.role,
        changesAllowed: allowsStaffChanges(example.definition),
        hasDestinationLayout: Boolean(layout),
        recordId: payload.recordId,
        modId: payload.modId
      });
      return reply({ error: refusal ?? 'Staff record deletion is not available.' }, 403);
    } else {
      return reply({ error: 'Invalid request.' }, 400);
    }
    const statuses: Record<StaffHandoffResult['status'], number> = { ok: 200, invalid: 422, conflict: 409, rejected: 422, uncertain: 409, 'too-large': 502 };
    return reply(result, statuses[result.status]);
  } catch {
    return reply({ error: 'Invalid JSON request.' }, 400);
  }
}

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const configError = deployConfigError();
  if (configError) return reply({ error: configError }, 503);
  const refused = gate(request, false);
  if (refused) return refused;
  const { id } = await context.params;
  const example = await previewIntakes.load(id);
  if (!example) return reply({ error: 'Unknown or invalid form.' }, 404);
  const accounts = staffAccounts();
  if (!accounts.length) return reply({ error: 'Staff review is not enabled for this preview.' }, 503);
  const access = await staffViewAccess(request, id, accounts);
  if (access.status === 'unauthenticated') return reply({ error: 'Staff sign-in is required.' }, 401);
  if (access.status === 'invalid') return reply({ error: 'Staff review is temporarily unavailable.' }, 503);
  if (access.status === 'forbidden') return reply({ error: 'This account does not have access to this staff view.' }, 403);
  // The export carries whole values: the file must not silently cut what someone wrote.
  const deployment = dataApiConfig();
  const layout = example.layout.fmLayoutName;
  const result = deployment && layout
    ? await deployStaffList(deployment, layout, example.definition.fields, true) as StaffHandoffResult
    : await staffList(id, true);
  if (result.status === 'too-large') {
    return reply({ error: 'The export is too large to transfer at once.' }, 502);
  }
  if (result.status !== 'ok' || !('records' in result)) {
    return reply({ error: 'The submissions are not available.' }, 502);
  }
  const rows = [staffCsvHeader(example.definition.fields),
    ...result.records.map((record) => staffCsvRow(example.definition.fields, record))];
  if ('truncated' in result && result.truncated === true) {
    // A capped export says so in the file itself, and the note states exactly what the file
    // carries - never why it stopped, because the file cannot know that. Rows beyond the note
    // are not silently gone.
    const total = typeof result.foundCount === 'number' ? ` of ${result.foundCount}` : '';
    rows.push(['#', `This export carries ${result.records.length} submission${result.records.length === 1 ? '' : 's'}${total}.`].join(','));
  }
  return new Response(`${rows.join('\r\n')}\r\n`, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${example.definition.id.replace(/[^a-z0-9_-]/gi, '')}-submissions.csv"`,
      'Cache-Control': 'no-store'
    }
  });
}
