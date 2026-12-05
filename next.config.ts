import type { NextConfig } from "next";

/**
 * Headers for the admin console: never framed (clickjacking), never indexed, no referrer leaking
 * console URLs to other origins (such as the storage links it opens), and no access to device
 * features it does not use.
 */
const adminConsoleHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      { source: "/admin", headers: adminConsoleHeaders },
      { source: "/admin/:path*", headers: adminConsoleHeaders },
    ];
  },
};

export default nextConfig;
