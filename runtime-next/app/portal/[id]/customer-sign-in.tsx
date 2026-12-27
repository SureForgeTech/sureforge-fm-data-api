// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { accentStyle, portalStyle } from '../../../lib/portal-style';

/** The page a customer sees until they are signed in, in the form's own look. */
export function CustomerSignInPage({ id, title, organization, accent, address, sampleAddress }: {
  id: string; title: string; organization?: string; accent?: string;
  /** Set when a signed-in customer has opened too many pages. */
  address?: string;
  /** Preview only: an invented customer who has sample records. */
  sampleAddress?: string;
}): React.JSX.Element {
  return <main className="portal-shell portal-sign-in-page" data-portal-style={portalStyle(id)} style={accentStyle(accent)}>
    <header className="portal-header">
      {organization ? <p className="portal-organization">{organization}</p> : null}
      <h1>{title}</h1>
      {address ? null : <p className="portal-description">Sign in to see your records.</p>}
    </header>
    <CustomerSignIn id={id} address={address} sampleAddress={sampleAddress} />
    {address ? <p className="portal-error" role="alert">Too many record requests. Try again shortly.</p> : null}
  </main>;
}

export default function CustomerSignIn({ id, address, sampleAddress }: { id: string; address?: string; sampleAddress?: string }): React.JSX.Element {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState('');
  const [previewCode, setPreviewCode] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (challenge) codeInput.current?.focus();
  }, [challenge]);

  async function post(body: Record<string, string>): Promise<void> {
    setPending(true);
    setError('');
    try {
      const response = await fetch(`/api/portal/${encodeURIComponent(id)}/sign-in`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      const result = await response.json();
      if (!response.ok) {
        setError(typeof result.error === 'string' ? result.error : 'Sign-in is temporarily unavailable.');
      } else if (body.action === 'request' && typeof result.challenge === 'string') {
        setChallenge(result.challenge);
        setPreviewCode(typeof result.previewCode === 'string' ? result.previewCode : '');
      } else {
        window.location.reload();
      }
    } catch {
      setError('Sign-in is temporarily unavailable. Try again shortly.');
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void post(challenge ? { action: 'verify', challenge, code } : { action: 'request', email });
  }

  return <section className={`portal-panel ${address ? 'portal-customer-account' : 'portal-customer-sign-in'}`} aria-label="Customer sign-in">
    {address ? <>
      <p>Signed in as {address}</p>
      <button type="button" disabled={pending} onClick={() => void post({ action: 'sign-out' })}>Sign out</button>
    </> : <form onSubmit={submit}>
      {!challenge ? <>
        <h2>Sign in</h2>
        <p id="customer-email-help">Enter the email address we have for you. We will send you a 10-digit code, so there is no password to remember.</p>
        {sampleAddress ? <p className="portal-preview-note">Sample data. Try <strong>{sampleAddress}</strong>.</p> : null}
        <label htmlFor="customer-email">Email address</label>
        <input id="customer-email" type="text" inputMode="email" autoComplete="email" required maxLength={254}
          aria-describedby="customer-email-help"
          value={email} onChange={(event) => setEmail(event.target.value)} />
        <button type="submit" disabled={pending}>Request a code</button>
      </> : <>
        <h2>Enter your code</h2>
        <p>If that address has records here, a code is on its way.</p>
        {previewCode ? <p className="portal-preview-note">Preview code <strong>{previewCode}</strong>. The published portal emails the code.</p> : null}
        <label htmlFor="customer-code">Sign-in code</label>
        <input id="customer-code" ref={codeInput} inputMode="numeric" autoComplete="one-time-code"
          required pattern="[0-9]{10}" maxLength={10} value={code} onChange={(event) => setCode(event.target.value)} />
        <button type="submit" disabled={pending}>Sign in</button>
        <button type="button" disabled={pending} onClick={() => {
          setChallenge('');
          setPreviewCode('');
          setCode('');
          setError('');
        }}>Use another address</button>
      </>}
    </form>}
    {error ? <p className="portal-error" role="alert">{error}</p> : null}
  </section>;
}
