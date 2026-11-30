import createMDX from '@next/mdx';

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Self-contained server + traced node_modules; the Dockerfile ships only this.
  output: 'standalone',
  // Configure pageExtensions to include MDX files
  pageExtensions: ['js', 'jsx', 'md', 'mdx', 'ts', 'tsx'],
  // "Tag" pages were renamed to "portal" pages; keep old links working.
  async redirects() {
    return [
      {source: '/tag/:slug', destination: '/portal/:slug', permanent: true},
      {source: '/tags', destination: '/portals', permanent: true},
    ];
  },
  // Legacy API calls (planRead, planWrite, ...) still hit the old Netlify functions.
  // A rewrite proxies the request through this server instead of redirecting the
  // browser, so a same-origin caller's fetch() stays same-origin — a redirect would
  // send the browser to a genuinely cross-origin URL, which legacy's lack of CORS
  // headers would then block from the client's own fetch() call. Next forwards the
  // query string automatically. Keep in sync with constants/legacy.ts.
  async rewrites() {
    return [
      {
        source: '/.netlify/:path*',
        destination: 'https://legacy.districtr.org/.netlify/:path*',
      },
    ];
  },
  // Path aliases are configured in tsconfig.json and automatically used by Next.js
  webpack: (config, {isServer, webpack}) => {
    // Exclude Node.js modules from client-side bundles
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
      };
    }
    return config;
  },
};

const withMDX = createMDX({
  // Add markdown plugins here if needed
});

export default withMDX(nextConfig);
