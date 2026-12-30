import type { NextConfig } from 'next';

// The public page is plain files: no server, so it fits free static hosting.
const config: NextConfig = {
  output: 'export',
  reactStrictMode: true,
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  transpilePackages: ['@oxcloud/config'],
};

export default config;
