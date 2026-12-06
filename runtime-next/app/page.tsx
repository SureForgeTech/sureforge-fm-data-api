// fmweb-managed: runtime template v26. Keep this file identical to the shipped template.
import Link from 'next/link';
import type { JSX } from 'react';
import { deployConfigIncomplete, deployMode } from '../lib/preview-security';

export const dynamic = 'force-dynamic';

export default function HomePage(): JSX.Element {
  if (deployMode() || deployConfigIncomplete()) {
    return <main className="runtime-home"><h1>FM Web</h1><p>Open the link you were given to use a form.</p></main>;
  }
  return (
    <main className="runtime-home">
      <h1>FM Web Runtime Template</h1>
      <p>Open a generated layout page to preview runtime rendering.</p>
      <p><Link href="/intake/event-registration">Try the event registration sample</Link></p>
      <p><Link href="/intake/feedback-request">Try the feedback or request sample</Link></p>
      <p><Link href="/layouts/example">Open Example Layout</Link></p>
    </main>
  );
}
