import { unstable_isUnrecognizedActionError } from "next/navigation";

export const SIGNED_OUT =
  "You've been signed out. Copy any unsaved text, then refresh this page to sign in again.";
export const UPDATED =
  "The app has been updated. Copy any unsaved text, then refresh this page.";
export const NOT_TAKEN =
  "The server couldn't handle this. You may have been signed out, or the app may be updating. Copy any unsaved text, then refresh this page.";

/**
 * Why a failed action needs the page refreshed, or null if it can simply be tried again, as after a network
 * error. This is how Next 16.4.6 reports each one (server-action-reducer.js):
 * - Our actions only redirect to sign-in. Next also opens that page by itself.
 * - The action isn't in the server's new deploy.
 * - The reply isn't an action's. Without a sign-in cookie that's what proxy.ts's redirect leads to, and nothing
 *   says so. A server that's restarting behind a proxy can look the same.
 */
export function needsRefresh(error: unknown): string | null {
  if (unstable_isUnrecognizedActionError(error)) return UPDATED;
  if (!(error instanceof Error)) return null;
  if ("digest" in error && String(error.digest).startsWith("NEXT_REDIRECT;"))
    return SIGNED_OUT;
  return error.message ===
    "An unexpected response was received from the server."
    ? NOT_TAKEN
    : null;
}
