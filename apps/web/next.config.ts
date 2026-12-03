import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The agent config contract is a workspace package shipped as TypeScript source.
  transpilePackages: ["@voice/agent-config"],
  cacheComponents: true,
  // Local phone-line testing opens `next dev` through an ngrok address (PUBLIC_BASE_URL); dev-only.
  allowedDevOrigins: ["*.ngrok-free.app", "*.ngrok-free.dev", "*.ngrok.app"],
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
