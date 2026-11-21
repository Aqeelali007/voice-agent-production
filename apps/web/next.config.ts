import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The agent config contract is a workspace package shipped as TypeScript source.
  transpilePackages: ["@voice/agent-config"],
  cacheComponents: true,
  experimental: {
    // Requests through proxy.ts are buffered up to this size and cut short beyond it; uploads are
    // up to 20 MB (MAX_DOCUMENT_BYTES), and the upload route refuses anything bigger first.
    proxyClientMaxBodySize: "21mb",
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
