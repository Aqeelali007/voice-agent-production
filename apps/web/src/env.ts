import path from "node:path";

import { loadEnvConfig } from "@next/env";

// Settings shared with the voice service (vendor keys, the model, DATA_DIR) live in the repo-root .env (see
// .env.example). Next.js only reads .env files in apps/web, so read the root one here; apps/web is the
// working directory of every script in this workspace.
const { combinedEnv } = loadEnvConfig(`${process.cwd()}/../..`, false, {
  info: () => {},
  error: console.error,
});

/** A server-side setting: real environment variables win over the repo-root .env. */
export function env(name: string): string | undefined {
  return process.env[name] || combinedEnv[name] || undefined;
}

/** Where uploaded documents live (`documents/<organization>/<document>`); the knowledge worker reads it too. */
export const DATA_DIR =
  env("DATA_DIR") ?? path.resolve(process.cwd(), "..", "..", "data");
