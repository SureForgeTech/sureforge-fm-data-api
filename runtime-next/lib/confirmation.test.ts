import { describe, expect, it } from 'vitest';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION } from '@fmweb/shared';
import { renderConfirmation, sendConfirmation } from './confirmation';
import { renderMessage, sendMail } from './mail';
import { otherCert, startStubRelay, stubCert } from './stub-relay';

const definition = intakeDefinitionSchema.parse({
  schemaVersion: INTAKE_SCHEMA_VERSION, id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
  environmentId: 'development', title: 'Event registration',
  fields: [
    { id: 'name', fmFieldName: ' Full Name ', label: 'Your name', kind: 'text' },
    { id: 'email', fmFieldName: 'Email Address', label: 'Email', kind: 'email' }
  ],
  confirmation: { addressFieldId: 'email', subject: 'Thanks, {name}', body: 'Hello {name},\nwe received your registration.' }
});
const values = { ' Full Name ': 'Ada', 'Email Address': 'ada@example.test' };

describe('the confirmation email', () => {
  it('fills the message from the answers and refuses a line break in an address or subject', () => {
    const rendered = renderConfirmation(definition, values)!;
    expect(rendered).toEqual({ to: 'ada@example.test', subject: 'Thanks, Ada', text: 'Hello Ada,\nwe received your registration.' });
    // The acceptance case: header injection through submitted values is refused - the message
    // is not built at all, so nothing carrying the injection can reach the relay.
    for (const hostile of [
      { ' Full Name ': 'Ada\r\nBcc: evil@example.test', 'Email Address': 'ada@example.test' },
      { ' Full Name ': 'Ada', 'Email Address': 'ada@example.test\r\nBcc: evil@example.test' }
    ]) {
      expect(() => renderConfirmation(definition, hostile)).toThrow(/line break/);
    }
    // The mail client refuses its own shape too, whatever reaches it.
    expect(() => renderMessage({ to: 'a@example.test', subject: 'ok\r\nBcc: evil', text: 'x', from: 'b@example.test' })).toThrow();
    expect(() => renderMessage({ to: 'not-an-address', subject: 'ok', text: 'x', from: 'b@example.test' })).toThrow();
  });

  it('refuses a body that would smuggle commands past a bare CR', () => {
    // The fail-before case (the review's P1): a lone \r in a submitted value was not a line
    // boundary, so a relay that reads bare CR as a break ran the injected commands.
    // The subject stays still and the payload rides the body - the shape the review used.
    const bodyOnly = intakeDefinitionSchema.parse({ ...definition, confirmation: { addressFieldId: 'email', subject: 'Thanks', body: 'Hello {name}' } });
    const hostile = { ' Full Name ': 'x\r.\rMAIL FROM:<attacker@x>\rRCPT TO:<victim@x>\rDATA\rSubject: pwn\r\rclick here\r.', 'Email Address': 'a@example.test' };
    const rendered = renderConfirmation(bodyOnly, hostile)!;
    const { data } = renderMessage({ ...rendered, from: 'portal@example.test' });
    // Every line boundary is CRLF - a lone \r cannot be a command break - and the payload's
    // dot-line is stuffed: it stays text, and the message ends only where sendMail ends it
    // (the protocol walk pins that there is exactly one terminator and one message).
    expect(data).not.toMatch(/\r(?!\n)/);
    expect(data).toContain('\r\n..\r\n');
  });

  it('says the record stands when the email cannot be sent, and never sends twice', async () => {
    // The acceptance case: email failure does not fail the submission.
    const sent: string[] = [];
    const failing = await sendConfirmation(definition, values, { FMWEB_MAIL_SMTP_URL: 'smtp://relay.invalid' },
      async () => { throw new Error('the relay is down'); });
    expect(failing).toMatchObject({ sent: false, reason: 'refused' });
    // The failure is logged without the address; the record is untouched by this function.
    const passing = await sendConfirmation(definition, values, { FMWEB_MAIL_SMTP_URL: 'smtp://relay.invalid', FMWEB_MAIL_FROM: 'portal@example.test' },
      async (_config, message) => { sent.push(message.to); });
    expect(passing).toEqual({ sent: true });
    expect(sent).toEqual(['ada@example.test']);
    // And an address that never arrived is its own outcome, not a failure of the record.
    expect(await sendConfirmation(definition, { ' Full Name ': 'Ada', 'Email Address': '' },
      { FMWEB_MAIL_SMTP_URL: 'smtp://relay.invalid' }, async () => { throw new Error('must not send'); }))
      .toEqual({ sent: false, reason: 'no-address' });
  });

  it('shows the message instead of sending it in the private preview', async () => {
    const outcome = await sendConfirmation(definition, values, {}, async () => { throw new Error('the preview sends nothing'); });
    expect(outcome).toEqual({ sent: false, shown: { to: 'ada@example.test', subject: 'Thanks, Ada', text: 'Hello Ada,\nwe received your registration.' } });
  });
});

describe('the mail client', () => {
  it('walks the whole protocol: greet, encrypt, authenticate, one message, quit', async () => {
    const relay = await startStubRelay();
    try {
      await sendMail({ url: `smtp://127.0.0.1:${relay.port}`, from: 'portal@example.test', user: 'u', password: 'p', tls: { ca: stubCert } },
        { to: 'ada@example.test', subject: 'Thanks, Ada', text: 'Hello Ada.\nWe received it.', from: 'portal@example.test' });
      expect(relay.dialogue[0]).toBe('EHLO fmweb-portal');
      expect(relay.dialogue).toContain('STARTTLS');
      expect(relay.dialogue.some((line) => line.startsWith('AUTH PLAIN'))).toBe(true);
      expect(relay.dialogue.filter((line) => line.startsWith('MAIL FROM'))).toEqual(['MAIL FROM:<portal@example.test>']);
      expect(relay.dialogue.filter((line) => line.startsWith('RCPT TO'))).toEqual(['RCPT TO:<ada@example.test>']);
      expect(relay.messages.join('\n')).toContain('Subject: Thanks, Ada');
      expect(relay.messages.join('\n')).toContain('Hello Ada.');
      expect(relay.dataCount()).toBe(1);
    } finally {
      await relay.close();
    }
  });

  it('verifies the relay certificate against what the operator trusted', async () => {
    // The fail-before case (the review's P2): nothing held the verification itself, so a change
    // that stops checking certificates would pass every suite. A certificate the operator did
    // not trust is refused even though the encryption completes.
    const relay = await startStubRelay({ tlsFromStart: true });
    try {
      await expect(sendMail({ url: `smtps://127.0.0.1:${relay.port}`, from: 'portal@example.test', tls: { ca: otherCert } },
        { to: 'a@example.test', subject: 'Hi', text: 'Body', from: 'portal@example.test' })).rejects.toThrow();
      expect(relay.dataCount()).toBe(0);
    } finally {
      await relay.close();
    }
  });

  it('refuses a relay that greets but offers no encryption', async () => {
    const relay = await startStubRelay({ encrypt: false });
    try {
      await expect(sendMail({ url: `smtp://127.0.0.1:${relay.port}`, from: 'b@example.test' },
        { to: 'a@example.test', subject: 'Hi', text: 'Body', from: 'b@example.test' })).rejects.toThrow(/no encryption/);
      expect(relay.dialogue.some((line) => line.startsWith('MAIL FROM'))).toBe(false);
      expect(relay.dataCount()).toBe(0);
    } finally {
      await relay.close();
    }
  });

  it('carries the operator trust to the smtps dial', async () => {
    // The fail-before case (the review's P2): the secure dial dropped the operator's own
    // certificate authority, so a relay on a private CA could never be used with smtps://.
    const relay = await startStubRelay({ tlsFromStart: true });
    try {
      await sendMail({ url: `smtps://127.0.0.1:${relay.port}`, from: 'portal@example.test', tls: { ca: stubCert } },
        { to: 'a@example.test', subject: 'Hi', text: 'Body', from: 'portal@example.test' });
      expect(relay.dataCount()).toBe(1);
    } finally {
      await relay.close();
    }
  });
});

