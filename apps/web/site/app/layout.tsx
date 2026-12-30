import '@fontsource-variable/sora';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@/app/globals.css';
import { BRAND } from '@oxcloud/config/brand';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { THEME_SCRIPT } from '@/lib/theme-script';

const description = 'Publique bots, APIs HTTP e sites estáticos e acompanhe logs, saúde e versões.';

// Link previews need an absolute address, which is only known once the page has one.
const address = process.env.SITE_URL ?? process.env.CF_PAGES_URL;

export const metadata: Metadata = {
  ...(address ? { metadataBase: new URL(address) } : {}),
  title: { default: `${BRAND.name} — ${BRAND.tagline}`, template: `%s · ${BRAND.name}` },
  description,
  applicationName: BRAND.name,
  icons: { icon: '/brand/mark.png', apple: '/brand/mark.png' },
  openGraph: {
    siteName: BRAND.name,
    title: BRAND.name,
    description,
    locale: 'pt_BR',
    type: 'website',
    ...(address ? { images: ['/brand/hero-dark.webp'] } : {}),
  },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a constant script that sets the theme before paint. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
