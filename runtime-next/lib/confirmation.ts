// The confirmation email: what it says and who it goes to, decided by the saved definition and
// the visitor's own answers - and nothing in a request. A line break in an answer can never
// become a header; a failure here never touches the record that was already saved.
import { intakeDefinitionSchema, type IntakeDefinition } from '@fmweb/shared';
import { sendMail } from './mail';

export interface RenderedConfirmation {
  to: string;
  subject: string;
  text: string;
}

const placeholder = /\{([a-z][a-z0-9_-]{0,63})\}/g;

/**
 * The message the definition asks for, with {fieldId} filled from the answers. A subject or an
 * address carrying a line break is refused outright: that is how a confirmation becomes a
 * header injection.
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
  const subject = fill(confirmation.subject);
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
  if (!url) {
    // The private preview sends nothing: it shows the message the visitor would get.
    return { sent: false, shown: rendered };
  }
  try {
    const from = environment.FMWEB_MAIL_FROM ?? '';
    const ca = environment.FMWEB_MAIL_CA ?? '';
    await send({ url, user: environment.FMWEB_MAIL_USER, password: environment.FMWEB_MAIL_PASSWORD, from,
      ...(ca ? { tls: { ca } } : {}) },
    { ...rendered, from });
    return { sent: true };
  } catch {
    // The failure is the operator's to read in the host log; the visitor is told the truth -
    // the record is saved and the email is not - and no address is written to the log.
    console.error('fmweb: the confirmation email could not be sent; the submission stands.');
    return { sent: false, reason: 'refused' };
  }
}
