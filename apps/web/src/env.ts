import { loadEnvConfig } from "@next/env";

// Settings shared with the voice service (vendor keys, DATABASE_FILE) live in the repo-root .env (see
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
