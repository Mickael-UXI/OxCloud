import type { NextConfig } from 'next';

const api = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const development = process.env.NODE_ENV !== 'production';

// The panel only talks to its own origin and to the API (HTTP, SSE and WebSocket).
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self' ${api} ${api.replace(/^http/, 'ws')}${development ? ' ws://localhost:* ws://127.0.0.1:*' : ''}`,
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  // Keeps the dev server from writing tool instruction files into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  transpilePackages: ['@oxcloud/config', '@oxcloud/contracts'],
  // The API only accepts the panel at its configured address, so signing in would fail
  // for someone who typed the numeric one.
  async redirects() {
    const panel = new URL(process.env.PANEL_URL || 'http://localhost:3000');
    if (panel.hostname !== 'localhost') return [];
    return [
      {
        source: '/:path*',
        has: [{ type: 'host' as const, value: '127.0.0.1' }],
        destination: `${panel.origin}/:path*`,
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};

export default config;
