import type { NextConfig } from "next";

// next dev and next build read .env from this folder; variables already set in the shell win.
// In Docker the file is not copied into the image; compose passes the environment instead.
const nextConfig: NextConfig = {
  // A self-contained server (node server.js) for the Docker image.
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  turbopack: { root: process.cwd() },
  experimental: {
    // src/proxy.ts runs on /api, and Next cuts request bodies passing through it at 10 MB by
    // default. Uploads may be 20 MiB (src/server/platform/media.ts) plus multipart overhead.
    proxyClientMaxBodySize: "25mb",
  },
  // Older addresses of the sign-in and app pages; the query string is kept.
  async redirects() {
    return [
      { source: "/signin", destination: "/login", permanent: true },
      { source: "/worker/signin", destination: "/worker/login", permanent: true },
      { source: "/worker", destination: "/worker/login", permanent: true },
      { source: "/find", destination: "/app/find", permanent: true },
      { source: "/jobs", destination: "/app/jobs", permanent: true },
      { source: "/favicon.ico", destination: "/favicon.svg", permanent: true },
    ];
  },
};

export default nextConfig;
