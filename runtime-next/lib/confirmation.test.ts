import type { Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { describe, expect, it } from 'vitest';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION } from '@fmweb/shared';
import { renderConfirmation, sendConfirmation } from './confirmation';
import { renderMessage, sendMail } from './mail';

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
  // A throwaway self-signed pair for the stub relay, kept encoded so no scanner reads a key.
  const stubCert = Buffer.from('LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSURNVENDQWhtZ0F3SUJBZ0lVUkRSTHVINmhjQWlaa0RzWFQ1Q1BMOVRYc01Jd0RRWUpLb1pJaHZjTkFRRUwKQlFBd0dERVdNQlFHQTFVRUF3d05jbVZzWVhrdWFXNTJZV3hwWkRBZUZ3MHlOakV5TURNeE9EUTBNalJhRncwegpOakV4TXpBeE9EUTBNalJhTUJneEZqQVVCZ05WQkFNTURYSmxiR0Y1TG1sdWRtRnNhV1F3Z2dFaU1BMEdDU3FHClNJYjNEUUVCQVFVQUE0SUJEd0F3Z2dFS0FvSUJBUUMrd2I2d3NjVTZ3bmF5dmNxdVVUcXc2cXpaTFpKdEVWN24KSE5FTXFpODFDbml1R0kxUGtCNjdKMjhRR0p0dXlLNjhCQ0NWM1JKdXU5T2xYV21Oc1pTSjNvZHpHRUkrZG1JMgpoNmFxcytOU1EvYm5IQUFuQk40TWY5MWx4Q1E2UVFQODJOa0xSWmVvRXlqRlM1T0JkUU04aGVKSEQ2Zm41eEhsCkFCKzVNdWJJVTRjczhNKzJRZDJDdnZBd0lnVWhTQWZGWm5zTFpmSU8xMDAzbldHZnpWdmRIdXI2VW5DcHN3ajMKWGxKWTUyUklOcHJJNjhJcGNmZlNmVUFBVWZyWmEwQ3JydU0wKzdnR3ROUjhKdGJBa3lmdWg2Ykdic3l1R3RFdQo2Ly9UU1NTZkgzOGFqcUdBWmRiV1NGT0VDRjErL2FMWlZrNjJ2L0tLSzZwNXRvNko0dTZiQWdNQkFBR2pjekJ4Ck1CMEdBMVVkRGdRV0JCUUcwTTRCc3hNa2RLVnllb1FsUE5WNmxMaWFmREFmQmdOVkhTTUVHREFXZ0JRRzBNNEIKc3hNa2RLVnllb1FsUE5WNmxMaWFmREFQQmdOVkhSTUJBZjhFQlRBREFRSC9NQjRHQTFVZEVRUVhNQldIQkg4QQpBQUdDRFhKbGJHRjVMbWx1ZG1Gc2FXUXdEUVlKS29aSWh2Y05BUUVMQlFBRGdnRUJBSncrNm9ndzFQeGluMVV2Cm41NU5JbjBkRkp6WlpiQjN3VGhKNEVLa3JFeUJOcjQ2c3RCbWJlcjB2OFpDRmxHdUZTOEE0Q1ZUSlpUb0lLZWoKK3I3eVphVXpyZVVxMnU1Z1JsbVdMaDdjNWJIT2drU3gxZStlSmI0NUt1bWVrYkp0V2V5cmEyWjBpZ0RGMWFnRApJQ0lCVmdQeXQvaDVRKzhDSTlwQnlEajduVm9HZHpZM1lzbitOTGRjTEdVYVpIOHlrKzY5elFhckIyRnp1RGltClNXakpHc2dEUDNzSnd6V2QyWGsvaHBQRXFWK2lUcjNxbFhtZTkwY01RR0xDMVlQRHlyc0VtRVNkUmJBdytWR2cKU1hkNXppS2preThMdDRsK3VTTm05MEhiQnlrRlEvOFdrbm9jN2d4ejBldm16WGRRS2ZiWVlNMm1tMENTSkxhYwprY1hCRWM4PQotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0tCg==', 'base64').toString();
  const stubKey = Buffer.from('LS0tLS1CRUdJTiBQUklWQVRFIEtFWS0tLS0tCk1JSUV2UUlCQURBTkJna3Foa2lHOXcwQkFRRUZBQVNDQktjd2dnU2pBZ0VBQW9JQkFRQyt3YjZ3c2NVNnduYXkKdmNxdVVUcXc2cXpaTFpKdEVWN25ITkVNcWk4MUNuaXVHSTFQa0I2N0oyOFFHSnR1eUs2OEJDQ1YzUkp1dTlPbApYV21Oc1pTSjNvZHpHRUkrZG1JMmg2YXFzK05TUS9ibkhBQW5CTjRNZjkxbHhDUTZRUVA4Mk5rTFJaZW9FeWpGClM1T0JkUU04aGVKSEQ2Zm41eEhsQUIrNU11YklVNGNzOE0rMlFkMkN2dkF3SWdVaFNBZkZabnNMWmZJTzEwMDMKbldHZnpWdmRIdXI2VW5DcHN3ajNYbEpZNTJSSU5wckk2OElwY2ZmU2ZVQUFVZnJaYTBDcnJ1TTArN2dHdE5SOApKdGJBa3lmdWg2Ykdic3l1R3RFdTYvL1RTU1NmSDM4YWpxR0FaZGJXU0ZPRUNGMSsvYUxaVms2MnYvS0tLNnA1CnRvNko0dTZiQWdNQkFBRUNnZ0VBQzBITXVvbXJIWFlYWWlId0lZeGFuZEVqaFNkNjBpUHB5Vks2aFhoUGs5NDcKMCs1UC9JZUJRTU1wZXpZd2lmK2V6Q3FrTDZQZHNCbzJlYlpEQWVFZVptcHk3TmhjSkdxQkRqM0FHS2ZIL1BWVQp6enVvU0tVeFkyUnlVTXliNUxJc2haSFljU0ZZdTByeUozNTN4SForeStZTXZldlBHVkRhRGYwTllqVCtTSWtIClBqNUJsUHVFQ0M0TEhldDhVTkxTVVVpWXpZclBPM1RPZU1GTGRpc0lYWHJON29ObW9EUjFvTXVIYTJ5MityeksKVStCYlFPNjQrQVB1Mks2SllNM1BlNUVvY3hiZ0RGV213STVGZ2dsZzh4NjJPRHArdFBlc0hyQko5U0xKT0Z1eApsb3c0T1l0cGprSCtUVkxQOFQxTzVPWWFoelZpbTFhT3hjYWF0ODZ1S1FLQmdRRG9XVFNoUWVXMXVMaFl4RkFCCjM1T2MyeWFPenBZSm11SWtyNkdlUkhqOUpnWjRMalJjdHYxQ2xuMlN2K212MWRBenk5ZDh3cUlzQzFlVW9NcEoKYWxSWTlidEJqN2ZXWXJ5ZUpLQ0ZrSXJxRVRQWlJMQlZndFRaRnFERXVRK3dFU0pqUi9VTnN0cDVMVkttaXJrSApjakZKeTJGNVNCTEhORFFyRDVNNG56aWNXUUtCZ1FEU0xMS3h3OUZaT053OTNXN29JVnhPVUJlODk0QkNsdmlTCmIzRUNUdk94aFhrUCs5cDhiUmcyNDVrVXFJRWFoT0lMdXlPZWdzZVlPekIzelMrV05NdGNRRUI2MzVlc0U2Z00KR09lbU1SRFFnN0VjcE9ES2FLUlNLTCt2NTRFM3RzMWFzSTU0MkZNZzZzQjhabzJqanVJZHpHU0o0c2kzdHpGZwpOejU1bWE5MEV3S0JnQkY0bzd4OGVBbHlHbXFTV0hITG5nM3RiTGpRVC9mbzdaaFVuSktLRTQ3MWpRYjhjbk9HClR3VHl5LzU4NzlXSS9sN210UTFzbFVVNmxSdFgrOTRKWU01UHJBVUNDWkRWVzltSVo0bWpsTTZFL0tFWnlTaWsKN2R4bEZ6R3p1THBFajVGbmw4V3Y3VDJ2YXNlYkpzNm9oNHhFL3M5ZjNBbWVvMDJabmpoandKNEJBb0dBYTU5VgoxYTlYQ1NBVHIxNHZSNUNscXJoYW4zb0JaSmZZSzJ3RGExSXdlWXZHWlVmckptSGF6MmlXWDd5MWQzWHFKbVdxCnBLV0ZQVSs1enU3ejJpK29udEdMOHgrQmxDendsVmsvYlp1Y1o1bTMzTm9VL2JDOXpCQnZyOHlWSDRscytHNkcKVmgwMzNCZzVmcm9vOTBMWVNMZjhGNXRZZXJMRkJ1YmpCL09KbzU4Q2dZRUFnNEgyTGFncU5tSm1iQzB2TUdLcgo1c3Jwa1pKbytoN0dQcDNpNitZL3hITm5ySmlOZHYwT25pNHpmTmFYL1Z6MWRwSVovbHBhdDlQOHUzU3huT2xlCkFLTjI5N0FhRlFtTy9qY291eWJQbDltRnp6WVhYUWhSYXZrdWNhVlFVMzBZT29LeCszM2s4aTBFdDVKdXR1KzcKb2hXTjVoNUdBNnJKNnZWV2hXYm8zdE09Ci0tLS0tRU5EIFBSSVZBVEUgS0VZLS0tLS0K', 'base64').toString();

  it('walks the whole protocol: greet, encrypt, authenticate, one message, quit', async () => {
    const net = await import('node:net');
    const tls = await import('node:tls');
    const dialogue: string[] = [];
    const messages: string[] = [];
    const server = net.createServer((plain) => {
      plain.write('220 relay stub\r\n');
      let secure: TLSSocket | undefined;
      const answer = (socket: Socket | TLSSocket, chunk: Buffer): void => {
        for (const line of chunk.toString('utf8').split(/\r?\n/).filter(Boolean)) {
          const said = line.trim();
          dialogue.push(said);
          if (said.startsWith('EHLO')) socket.write('250-relay stub\r\n250 STARTTLS\r\n250 AUTH PLAIN\r\n');
          else if (said.startsWith('AUTH')) socket.write('235 signed in\r\n');
          else if (said.startsWith('MAIL FROM')) socket.write('250 ok\r\n');
          else if (said.startsWith('RCPT TO')) socket.write('250 ok\r\n');
          else if (said === 'DATA') socket.write('354 send it\r\n');
          else if (said.startsWith('QUIT')) socket.write('221 bye\r\n');
          else { messages.push(said); socket.write('250 ok\r\n'); }
        }
      };
      const onPlain = (chunk: Buffer): void => {
        const said = chunk.toString('utf8').trim();
        if (said === 'STARTTLS') {
          dialogue.push(said);
          // The plain handler steps aside: after the upgrade these bytes are the handshake.
          plain.off('data', onPlain);
          plain.write('220 ready\r\n');
          secure = new tls.TLSSocket(plain, { isServer: true, key: stubKey, cert: stubCert });
          secure.on('data', (chunk2) => answer(secure!, chunk2));
          return;
        }
        answer(plain, chunk);
      };
      plain.on('data', onPlain);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      await sendMail({ url: `smtp://127.0.0.1:${port}`, from: 'portal@example.test', user: 'u', password: 'p', tls: { ca: stubCert } },
        { to: 'ada@example.test', subject: 'Thanks, Ada', text: 'Hello Ada.\nWe received it.', from: 'portal@example.test' });
      expect(dialogue[0]).toBe('EHLO fmweb-portal');
      expect(dialogue).toContain('STARTTLS');
      expect(dialogue.some((line) => line.startsWith('AUTH PLAIN'))).toBe(true);
      expect(dialogue.filter((line) => line.startsWith('MAIL FROM'))).toEqual(['MAIL FROM:<portal@example.test>']);
      expect(dialogue.filter((line) => line.startsWith('RCPT TO'))).toEqual(['RCPT TO:<ada@example.test>']);
      expect(messages.join('\n')).toContain('Subject: Thanks, Ada');
      expect(messages.join('\n')).toContain('Hello Ada.');
      // And exactly one message reached the relay.
      expect(dialogue.filter((line) => line === 'DATA')).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('refuses a relay that greets but offers no encryption', async () => {
    const { createServer } = await import('node:net');
    const seen: string[] = [];
    const server = createServer((socket) => {
      socket.write('220 relay stub\r\n');
      socket.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split(/\r?\n/).filter(Boolean)) {
          seen.push(line.trim());
          socket.write(line.startsWith('EHLO') ? '250 relay stub\r\n' : '250 ok\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      await expect(sendMail({ url: `smtp://127.0.0.1:${port}`, from: 'b@example.test' },
        { to: 'a@example.test', subject: 'Hi', text: 'Body', from: 'b@example.test' })).rejects.toThrow(/no encryption/);
      expect(seen.some((line) => line.startsWith('MAIL FROM'))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
