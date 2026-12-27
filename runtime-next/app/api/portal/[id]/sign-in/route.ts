// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { after, type NextRequest } from 'next/server';
import {
  CODE_LIFE_SECONDS, CUSTOMER_COOKIE, customerCookie, markCustomerCodeDelivered, normalizeCustomerEmail,
  requestCustomerCode, signOutCustomer, verifyCustomerCode
} from '../../../../../lib/customer-session';
import { previewIntakes } from '../../../../../lib/intake-registry';
import { sendMail } from '../../../../../lib/mail';
import { portalSourceFor } from '../../../../../lib/portal-source';
import { hasCustomerRecord } from '../../../../../lib/portal-views';
import {
  deployConfigIncomplete, deployMode, PORTAL_UNAVAILABLE, previewHostAllowed, previewSessionAllowed, sameOrigin
} from '../../../../../lib/preview-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 4096;
const reply = (value: object, status: number, headers?: Record<string, string>) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

async function readBody(request: NextRequest): Promise<Record<string, unknown> | undefined> {
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const buffer = new Uint8Array(MAX_BODY_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length + length > buffer.length) {
        void reader.cancel().catch(() => undefined);
        return undefined;
      }
      buffer.set(value, length);
      length += value.length;
    }
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  } finally {
    reader.releaseLock();
  }
  return undefined;
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  if (deployConfigIncomplete()) return reply({ error: PORTAL_UNAVAILABLE }, 503);
  if (!previewHostAllowed(request)) return reply({ error: 'Preview Host is not allowed.' }, 403);
  if (!previewSessionAllowed(request)) return reply({ error: 'Preview session is required.' }, 401);
  if (!sameOrigin(request)) return reply({ error: 'This request must come from the portal.' }, 403);
  const body = await readBody(request);
  if (!body) return reply({ error: 'Send a JSON object of at most 4096 bytes.' }, 400);

  const { id } = await context.params;
  const example = await previewIntakes.load(id);
  const views = example?.definition.views;
  const customerViews = (['list', 'detail'] as const).filter((kind) => views?.[kind]?.access === 'customer');
  if (!example || customerViews.length === 0) return reply({ error: 'This form has no customer record pages.' }, 404);

  if (body.action === 'sign-out') {
    signOutCustomer(request.cookies.get(CUSTOMER_COOKIE)?.value);
    return reply({ status: 'signed-out' }, 200, { 'Set-Cookie': customerCookie() });
  }
  if (body.action === 'verify') {
    const result = verifyCustomerCode(id, body.challenge, body.code);
    if (result && 'token' in result) return reply({ status: 'signed-in' }, 200, { 'Set-Cookie': customerCookie(result.token) });
    if (result && 'retryAfter' in result) return reply({ error: 'Too many attempts. Wait a minute and try again.' }, 429,
      { 'Retry-After': String(result.retryAfter) });
    return reply({ error: 'That code could not be verified. Try again or request a new code.' }, 401);
  }
  if (body.action !== 'request') return reply({ error: 'Choose a sign-in action.' }, 400);

  const address = normalizeCustomerEmail(body.email);
  if (!address) return reply({ error: 'Enter a valid email address.' }, 400);
  const deployed = deployMode();
  const { FMWEB_MAIL_SMTP_URL: url, FMWEB_MAIL_FROM: from, FMWEB_MAIL_USER: user,
    FMWEB_MAIL_PASSWORD: password, FMWEB_MAIL_CA: ca } = process.env;
  if (deployed && (!url || !from)) {
    const missing = [!url && 'FMWEB_MAIL_SMTP_URL', !from && 'FMWEB_MAIL_FROM'].filter(Boolean).join(' and ');
    console.error(`fmweb: Customer sign-in email is unavailable. Set ${missing} on the host.`);
    return reply({ error: 'Sign-in email is temporarily unavailable. Try again later.' }, 503);
  }

  const issued = requestCustomerCode(id, address, Date.now(), deployed);
  if ('retryAfter' in issued) return reply({ error: 'Too many code requests. Try again shortly.' }, 429,
    { 'Retry-After': String(issued.retryAfter) });

  const { challenge, code, deliver } = issued;
  if (deployed && url && from) {
    // Schedule every deployed response alike. Address-specific work stays off the response path.
    after(async () => {
      if (!deliver) return;
      try {
        let visible = false;
        for (const kind of customerViews) {
          const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', kind, undefined, address);
          if (!source) throw new Error('No customer record source.');
          if (await hasCustomerRecord(example.definition, kind, source, address)) {
            visible = true;
            break;
          }
        }
        if (!visible) return;
        const title = example.definition.title.replace(/[^\S ]|\p{Cc}/gu, ' ').trim();
        await sendMail({ url, user, password, from, ...(ca ? { tls: { ca } } : {}) }, {
          from, to: address, subject: `Your sign-in code for ${title}`,
          text: `Your sign-in code for ${title} is ${code}. It lasts 10 minutes. If you did not request it, you can ignore this email.`
        });
        markCustomerCodeDelivered(challenge);
      } catch {
        console.error('fmweb: A customer sign-in email could not be prepared or sent. Check FileMaker and mail settings.');
      }
    });
  }
  return reply({ status: 'sent', challenge, expiresInSeconds: CODE_LIFE_SECONDS, ...(deployed ? {} : { previewCode: code }) }, 202);
}
