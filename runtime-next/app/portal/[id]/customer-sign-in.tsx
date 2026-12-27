// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';

export default function CustomerSignIn({ id, address }: { id: string; address?: string }): React.JSX.Element {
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

  return <section className="portal-panel portal-customer-sign-in" aria-label="Customer sign-in">
    {address ? <div className="portal-customer-account">
      <p>Signed in as {address}</p>
      <button type="button" disabled={pending} onClick={() => void post({ action: 'sign-out' })}>Sign out</button>
    </div> : <form onSubmit={submit}>
      {!challenge ? <>
        <label htmlFor="customer-email">Email address</label>
        <input id="customer-email" type="text" inputMode="email" autoComplete="email" required maxLength={254}
          value={email} onChange={(event) => setEmail(event.target.value)} />
        <button type="submit" disabled={pending}>Request a code</button>
      </> : <>
        <p>If that address has records here, a code is on its way.</p>
        {previewCode ? <p>Preview code <strong>{previewCode}</strong>. The published portal emails the code.</p> : null}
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
