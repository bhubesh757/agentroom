/** @type {import('next').NextConfig} */
// Static export served by the core at /app (CONTRACTS.md). `next dev` also serves under /app.
const nextConfig = {
  output: 'export',
  basePath: '/app',
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
};

export default nextConfig;
