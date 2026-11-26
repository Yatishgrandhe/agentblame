import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    // The wasm-bindgen glue (src/wasm/codecity.js) contains a fallback
    // `new URL('codecity_bg.wasm', import.meta.url)` that is never executed,
    // because CodeCity always passes module_or_path explicitly. The binary is
    // served from public/wasm/, so suppress only that unresolved reference.
    ignoreIssue: [
      {
        path: "**/src/wasm/codecity.js",
        title: /codecity_bg\.wasm/,
      },
    ],
  },
};

export default nextConfig;
