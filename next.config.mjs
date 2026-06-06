/** @type {import('next').NextConfig} */
const nextConfig = {
  // Allows an isolated build dir (e.g. for verification) without clobbering
  // the dev server's .next cache: NEXT_DIST_DIR=.next-verify npm run build
  distDir: process.env.NEXT_DIST_DIR || ".next",
  reactStrictMode: true,
  // Allow large request bodies to flow through API routes (streaming uses Range, not body).
  experimental: {
    // Let server actions / route handlers run without arbitrary body size caps.
  },
};

export default nextConfig;
