/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  experimental: {
    instrumentationHook: true,
  },
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'image.mux.com' },
      { protocol: 'https', hostname: 'stream.mux.com' },
      { protocol: 'https', hostname: '*.mux.com' },
      { protocol: 'https', hostname: 'bewithme.live' },
      { protocol: 'https', hostname: 'www.bewithme.live' },
    ],
  },
  // Links that have been handed out (ads, DMs, old posts) but were never
  // pages. `/` already opens on the Live tab, so `/?tab=live` lands correctly
  // without touching pages/index.tsx.
  async redirects() {
    return [
      { source: '/live', destination: '/?tab=live', permanent: false },
      { source: '/explore', destination: '/search', permanent: false },
    ];
  },
  async headers() {
    // Keep non-production Vercel deployments out of search results.
    if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') {
      return [{ source: '/:path*', headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] }];
    }
    return [];
  },
  async rewrites() {
    const seoRewrites = [
      { source: '/robots.txt', destination: '/api/seo/robots' },
      { source: '/sitemap.xml', destination: '/api/seo/sitemap' },
    ];
    // Only proxy in development
    if (process.env.NODE_ENV === 'development') {
      return [
        ...seoRewrites,
        {
          source: '/api/:path*',
          destination: 'http://localhost:3001/api/:path*',
        },
      ];
    }
    return seoRewrites;
  },
};

// Only wrap with Sentry when a DSN is configured, to avoid upload errors locally.
if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { withSentryConfig } = require('@sentry/nextjs');
  module.exports = withSentryConfig(nextConfig, {
    silent: true,
    org: process.env.SENTRY_ORG,
    project: process.env.SENTRY_PROJECT,
    widenClientFileUpload: true,
    disableLogger: true,
  });
} else {
  module.exports = nextConfig;
}
