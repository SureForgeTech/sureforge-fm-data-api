import type { Metadata } from 'next';
import type { JSX, ReactNode } from 'react';
import { deployConfigIncomplete, deployMode } from '../lib/preview-security';
import './styles.css';

export function generateMetadata(): Metadata {
  if (deployMode() || deployConfigIncomplete()) return { title: 'Portal' };
  return { title: 'FM Web Runtime', description: 'Generated runtime for FileMaker web layouts' };
}

export default function RootLayout({ children }: { children: ReactNode }): JSX.Element {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
