// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// The confirmation email: what it says and who it goes to, decided by the saved definition and
// the visitor's own answers - and nothing in a request. A line break in an answer can never
// become a header; a failure here never touches the record that was already saved.
import { intakeDefinitionSchema, type IntakeDefinition } from '@fmweb/shared';
import { sendMail } from './mail';
import { deployMode } from './preview-security';

export interface RenderedConfirmation {
  to: string;
  subject: string;
  text: string;
}

const placeholder = /\{([a-z][a-z0-9_-]{0,63})\}/g;
const CONFIRMATION_WINDOW_MS = 60 * 60 * 1000;
const confirmations = new Map<string, number[]>();

function admitConfirmation(address: string, now = Date.now()): boolean {
  const cutoff = now - CONFIRMATION_WINDOW_MS;
  // Entries are ordered by their most recent send, so expiry only visits old entries.
  for (const [recipient, times] of confirmations) {
    if (times[times.length - 1]! > cutoff) break;
    confirmations.delete(recipient);
  }
  const key = address.toLowerCase();
  const recent = confirmations.get(key)?.filter((time) => time > cutoff) ?? [];
  if (recent.length >= 3) return false;
  recent.push(now);
  confirmations.delete(key);
  confirmations.set(key, recent);
  return true;
}

/**
 * Fill {fieldId} in the body. Older forms with a subject placeholder use the form title.
 */
export function renderConfirmation(definition: IntakeDefinition,
  values: Readonly<Record<string, string | number>>): RenderedConfirmation | undefined {
  const form = intakeDefinitionSchema.parse(definition);
  const confirmation = form.confirmation;
  if (!confirmation) return undefined;
  const byId = new Map(form.fields.map((field) => [field.id, field]));
  const fill = (text: string): string =>
    text.replace(placeholder, (whole, id: string) => {
      const field = byId.get(id);
      return field ? String(values[field.fmFieldName] ?? '') : whole;
    });
  const address = byId.get(confirmation.addressFieldId);
  if (!address) throw new Error('The confirmation address must come from a field of this form.');
  const to = String(values[address.fmFieldName] ?? '').trim();
  const subject = [...confirmation.subject.matchAll(placeholder)].some(([, id]) => byId.has(id!))
    ? form.title : confirmation.subject;
  // The body is the body: only the envelope and the headers need their line breaks taken out.
  if (/[\r\n]/.test(to) || /[\r\n]/.test(subject)) throw new Error('A confirmation address or subject may not contain a line break.');
  return { to, subject, text: fill(confirmation.body) };
}

export type ConfirmationOutcome =
  | { sent: true }
  | { sent: false; shown: RenderedConfirmation }
  | { sent: false; reason: 'no-address' | 'refused' };

/**
 * Send the confirmation - or, in the private preview, show it instead. The record is already
 * saved when this runs: every outcome here is a note on a success, never a failure of the
 * submission, and nothing retries a write.
 */
export async function sendConfirmation(definition: IntakeDefinition,
  values: Readonly<Record<string, string | number>>,
  environment: Readonly<Record<string, string | undefined>> = process.env,
  send: typeof sendMail = sendMail): Promise<ConfirmationOutcome> {
  let rendered: RenderedConfirmation | undefined;
  try {
    rendered = renderConfirmation(definition, values);
  } catch {
    return { sent: false, reason: 'refused' };
  }
  if (!rendered) return { sent: true };
  if (!rendered.to) return { sent: false, reason: 'no-address' };
  const url = environment.FMWEB_MAIL_SMTP_URL ?? '';
  const from = environment.FMWEB_MAIL_FROM ?? '';
  if ((!url || !from) && deployMode(environment)) {
    const missing = [!url && 'FMWEB_MAIL_SMTP_URL', !from && 'FMWEB_MAIL_FROM'].filter(Boolean).join(' and ');
    console.error(`fmweb: The confirmation email was skipped. Set ${missing} on the host to send confirmations.`);
    return { sent: false, reason: 'refused' };
  }
  if (!url) {
    // The private preview sends nothing: it shows the message the visitor would get.
    return { sent: false, shown: rendered };
  }
  if (!admitConfirmation(rendered.to)) {
    console.error('fmweb: The confirmation email was skipped because this recipient reached the hourly limit.');
    return { sent: false, reason: 'refused' };
  }
  try {
    const ca = environment.FMWEB_MAIL_CA ?? '';
    await send({ url, user: environment.FMWEB_MAIL_USER, password: environment.FMWEB_MAIL_PASSWORD, from,
      ...(ca ? { tls: { ca } } : {}) },
    { ...rendered, from });
    return { sent: true };
  } catch {
    // The failure is the operator's to read in the host log; the visitor is told the truth -
    // the record is saved and the email is not - and no address is written to the log.
    console.error('fmweb: The confirmation email could not be sent. Check the mail settings on the host.');
    return { sent: false, reason: 'refused' };
  }
}
