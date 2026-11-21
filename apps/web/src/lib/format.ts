import { AGENT_TYPES } from "@voice/agent-config";

// shortcut: dates show in India time for everyone; use each workspace's time zone once there's a setting.
const DATE = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeZone: "Asia/Kolkata",
});
const DATE_TIME = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});

export const formatDate = (date: Date) => DATE.format(date);
export const formatDateTime = (date: Date) => DATE_TIME.format(date);

/** A length of time: "45 s", "2 min 5 s", "3 h 20 min". */
export function formatSeconds(seconds: number) {
  const secs = Math.max(0, Math.round(seconds));
  if (secs < 60) return `${secs} s`;
  if (secs < 3600) return `${Math.floor(secs / 60)} min ${secs % 60} s`;
  return `${Math.floor(secs / 3600)} h ${Math.floor((secs % 3600) / 60)} min`;
}

/** How long between two times. */
export const formatDuration = (from: Date, to: Date) =>
  formatSeconds((to.getTime() - from.getTime()) / 1000);

/** "840 ms", "1.24 s"; "–" when there's nothing to measure. */
export const formatMs = (ms: number | null) =>
  ms === null
    ? "–"
    : ms < 1000
      ? `${Math.round(ms)} ms`
      : `${(ms / 1000).toFixed(2)} s`;

/** "83%"; "–" when there's nothing to measure. */
export const formatPercent = (rate: number | null) =>
  rate === null ? "–" : `${Math.round(rate * 100)}%`;

/** "customer_support" → "Customer support". */
export function agentTypeLabel(type: string | null) {
  if (!type || !(AGENT_TYPES as readonly string[]).includes(type))
    return "Type not set yet";
  const words = type.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const LANGUAGE_NAMES = {
  "te-IN": "Telugu",
  "hi-IN": "Hindi",
  "en-IN": "English",
} as const;

/** "Telugu" for "te-IN"; another code as it is. */
export const languageName = (code: string | null) =>
  code ? (LANGUAGE_NAMES[code as keyof typeof LANGUAGE_NAMES] ?? code) : null;
