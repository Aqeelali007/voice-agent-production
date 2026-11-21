/** Where to go after sign-in: only paths on this site, never another origin (no open redirects). */
export function safeNext(next: unknown, fallback = "/dashboard") {
  return typeof next === "string" && /^\/(?![/\\])/.test(next)
    ? next
    : fallback;
}
