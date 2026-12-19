import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Resume Helper',
  description: 'Resume Helper dashboard'
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // suppressHydrationWarning: the Resume Helper extension marks <html data-rh-extension="1"> before React loads
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
