// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// The confirmation email's way out: SMTP, the protocol every mail provider speaks. The
// operator names their own relay in the host's environment - no account is created anywhere by
// this code - and the private preview sends nothing at all: it shows the message instead.
//
// The client is deliberately small: EHLO, STARTTLS when the URL is smtps:// or the relay answers
// STARTTLS, AUTH PLAIN or LOGIN, one message, QUIT. Anything it cannot do safely it refuses.
import { connect as connectTcp, isIP, type Socket } from 'node:net';
import { connect as connectTls, type TLSSocket } from 'node:tls';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  from: string;
}

export interface MailConfig {
  url: string;
  user?: string;
  password?: string;
  from: string;
  /** PEM text for the relay's certificate authority. It REPLACES the list Node trusts - the
   * verification is the same strength, the trust anchor is the operator's own. */
  tls?: { ca?: string | Buffer | Array<string | Buffer> };
}

/**
 * What the caller wants of one send.
 *
 * The signal is the way to stop a send that has taken too long: when it is aborted the
 * connection to the relay is closed, so a message the relay has not accepted cannot go out
 * afterwards. A caller that passes nothing keeps the old behaviour - the send runs until the
 * relay answers or the socket's own timeout ends it.
 */
export interface MailSendOptions {
  signal?: AbortSignal;
}

/** The message's own lines must not reach the headers: submitted values never break out. */
function safeHeader(name: string, value: string): string {
  if (/[\r\n]/.test(value) || /[\r\n]/.test(name)) throw new Error('A message header may not contain a line break.');
  return `${name}: ${value}`;
}

/**
 * One message, framed the way SMTP expects: the headers this code chooses and the body the
 * developer wrote. A line break in an address, a subject or a body line's start cannot add a
 * header - the values are folded and the headers are built from checked strings.
 */
export function renderMessage(message: MailMessage, date = new Date()): { envelope: { from: string; to: string }; data: string } {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(message.to)) throw new Error('The confirmation address is not an email address.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(message.from)) throw new Error('The sender address is not an email address.');
  const stamp = date.toUTCString().replace('GMT', '+0000');
  const headers = [
    safeHeader('Date', stamp),
    safeHeader('From', message.from),
    safeHeader('To', message.to),
    safeHeader('Subject', message.subject),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8'
  ];
  // Every line-ending form is a line boundary here: a lone \r in a submitted value must not
  // become a command on the wire (a relay that reads bare CR as a break would run it), and a
  // body line that begins a header stays behind the blank line before the body.
  const body = message.text.replace(/\r\n|\r|\n/g, '\n').split('\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line)).join('\r\n');
  return { envelope: { from: message.from, to: message.to }, data: `${headers.join('\r\n')}\r\n\r\n${body}\r\n` };
}

interface Reply { code: number; text: string }

function read(socket: Socket | TLSSocket): Promise<Reply> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    // A connection that is already closed never answers: say so at once instead of waiting.
    if (socket.destroyed) {
      reject(new Error('The mail relay closed the connection.'));
      return;
    }
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8');
      // A reply is complete when a line starts "<code> " (not "<code>-").
      const lines = buffer.split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1] ?? '';
      if (/^\d{3} /.test(last)) {
        socket.off('data', onData);
        resolve({ code: Number(last.slice(0, 3)), text: buffer });
      }
    };
    socket.on('data', onData);
    socket.once('error', reject);
    // A relay may hang up without an error. The read timer ends with the socket, so say so here.
    socket.once('close', () => { reject(new Error('The mail relay closed the connection.')); });
    socket.setTimeout(30000, () => { socket.destroy(); reject(new Error('The mail relay did not answer in time.')); });
  });
}

async function say(socket: Socket | TLSSocket, line: string): Promise<Reply> {
  // The connection was closed while the send was between two commands: the relay cannot hear
  // this one, and writing to a closed socket would only lose the message silently.
  if (socket.destroyed) throw new Error('The mail relay closed the connection.');
  socket.write(`${line}\r\n`);
  return read(socket);
}

/**
 * Send one message through the operator's relay. Returns without throwing only when the relay
 * accepted the message: a failure here must never be read as a sent mail.
 */
/** The certificate is checked against the host. TLS itself allows a server name but not an IP address. */
function tlsName(host: string): { host: string; servername?: string } {
  return isIP(host) ? { host } : { host, servername: host };
}

export async function sendMail(config: MailConfig, message: MailMessage,
  connectFn?: (url: URL) => Promise<Socket | TLSSocket>,
  options: MailSendOptions = {}): Promise<void> {
  const url = new URL(config.url);
  const secure = url.protocol === 'smtps:';
  const signal = options.signal;
  const dial = connectFn ?? ((target: URL) => new Promise<Socket | TLSSocket>((resolve, reject) => {
    const port = Number(target.port || (secure ? 465 : 587));
    const socket = secure
      ? connectTls({ port, ...tlsName(target.hostname), ...(config.tls ?? {}) }, () => resolve(socket))
      : connectTcp({ host: target.hostname, port }, () => resolve(socket));
    socket.once('error', reject);
    // The send was given up on while the connection was being made: close it here.
    if (signal) {
      const onAbort = (): void => {
        socket.destroy();
        reject(new Error('The mail relay did not answer in time.'));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }));
  let channel: Socket | TLSSocket = await dial(url);
  // The send was given up on: the connection is closed wherever the send is, so the relay
  // never gets the message and the caller hears that the send is over. The message the relay
  // had already accepted stays accepted - a mail that is on its way cannot be taken back.
  const stop = (): void => { channel.destroy(); };
  if (signal) {
    if (signal.aborted) {
      channel.destroy();
      throw new Error('The mail relay did not answer in time.');
    }
    signal.addEventListener('abort', stop, { once: true });
  }
  let accepted = false;
  try {
    const greeting = await read(channel);
    if (greeting.code !== 220) throw new Error('The mail relay did not greet.');
    let hello = await say(channel, 'EHLO fmweb-portal');
    if (hello.code !== 250) throw new Error('The mail relay refused the hello.');
    if (!secure) {
      // The submission port speaks in the clear until the relay offers the upgrade: take it,
      // and refuse to send the message without it.
      if (!/STARTTLS/i.test(hello.text)) throw new Error('The mail relay offers no encryption.');
      const offered = await say(channel, 'STARTTLS');
      if (offered.code !== 220) throw new Error('The mail relay refused to encrypt.');
      const plain = channel;
      channel = await new Promise<Socket | TLSSocket>((resolve, reject) => {
        const upgraded = connectTls({ socket: plain, ...tlsName(url.hostname), ...(config.tls ?? {}) }, () => resolve(upgraded));
        upgraded.once('error', reject);
        // The send was given up on while the connection was being encrypted: close it here.
        if (signal) {
          const onAbort = (): void => {
            plain.destroy();
            reject(new Error('The mail relay did not answer in time.'));
          };
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });
      hello = await say(channel, 'EHLO fmweb-portal');
      if (hello.code !== 250) throw new Error('The mail relay refused the hello after encryption.');
    }
    if (url.username || config.user) {
      const user = decodeURIComponent(url.username) || config.user || '';
      const password = decodeURIComponent(url.password) || config.password || '';
      const plain = Buffer.from(`\u0000${user}\u0000${password}`).toString('base64');
      const auth = await say(channel, `AUTH PLAIN ${plain}`);
      if (auth.code !== 235) throw new Error('The mail relay refused the account.');
    }
    const { envelope, data } = renderMessage(message);
    if ((await say(channel, `MAIL FROM:<${envelope.from}>`)).code !== 250) throw new Error('The mail relay refused the sender.');
    if ((await say(channel, `RCPT TO:<${envelope.to}>`)).code !== 250) throw new Error('The mail relay refused the recipient.');
    if ((await say(channel, 'DATA')).code !== 354) throw new Error('The mail relay refused the message.');
    if ((await say(channel, `${data}\r\n.`)).code !== 250) throw new Error('The mail relay did not accept the message.');
    accepted = true;
  } finally {
    signal?.removeEventListener('abort', stop);
    if (accepted) {
      // The relay has the message, so the caller must not wait for the goodbye: some relays hang up
      // or stay silent instead of answering it. The read timeout still closes a silent connection.
      channel.on('error', () => undefined);
      channel.resume();
      channel.end('QUIT\r\n');
    } else {
      channel.destroy();
    }
  }
}
