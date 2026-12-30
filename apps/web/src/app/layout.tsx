import '@fontsource-variable/sora';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import './globals.css';
import { BRAND } from '@oxcloud/config/brand';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from './providers';

const description = 'Publique bots, APIs HTTP e sites estáticos e acompanhe logs, saúde e versões.';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_PANEL_URL ?? 'http://localhost:3000'),
  title: { default: `${BRAND.name} — ${BRAND.tagline}`, template: `%s · ${BRAND.name}` },
  description,
  applicationName: BRAND.name,
  openGraph: { siteName: BRAND.name, title: BRAND.name, description, locale: 'pt_BR', type: 'website' },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

// Applied before the first paint so the saved theme never flashes.
const themeScript = `try{var t=localStorage.getItem('oxc-theme')||(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='dark'}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a constant script that sets the theme before paint. */}
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
