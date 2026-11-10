import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The agent config contract is a workspace package shipped as TypeScript source.
  transpilePackages: ["@voice/agent-config"],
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
};

export default nextConfig;
