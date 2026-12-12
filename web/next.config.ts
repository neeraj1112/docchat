import type { NextConfig } from "next";

// The browser talks only to this Next.js server; /api/* is passed on to the Express API.
// Same origin means the session cookie stays first-party and no CORS is needed.
// Rewrites are compiled at build time, so API_URL must be set when building.
const apiUrl = process.env.API_URL || "http://localhost:4000";

const nextConfig: NextConfig = {
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  experimental: {
    // Rewrites to the API time out after 30 s by default; answering can take longer than that
    // (the API's own model timeout is 90 s with one retry).
    proxyTimeout: 240_000,
    // Next buffers request bodies up to 10 MB by default and cuts the rest, which broke uploads
    // between 10 and 25 MB (the API's limit). Slightly above 25 MB so the API's own 413 is reached.
    proxyClientMaxBodySize: "26mb",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
