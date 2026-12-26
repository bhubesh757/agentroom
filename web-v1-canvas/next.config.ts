import type { NextConfig } from 'next';

// Static export served by the core at /app (CONTRACTS.md table). `next dev` also serves under /app.
const nextConfig: NextConfig = {
  output: 'export',
  basePath: '/app',
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
};

export default nextConfig;
