import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

// Everything is private unless listed here, so a new page is protected by default.
const PUBLIC_PAGES = new Set(["/", "/sign-in"]);
// /api/runtime/ checks its own session token (src/server/runtime/session.ts), not the cookie.
const PUBLIC_PREFIXES = ["/api/auth/", "/api/runtime/"];

/**
 * A fast first gate: sends visitors without a session cookie to sign-in. It doesn't validate the
 * session; every page and server action does that itself with requireOrg().
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (
    PUBLIC_PAGES.has(pathname) ||
    PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))
  )
    return NextResponse.next();
  if (getSessionCookie(request)) return NextResponse.next();

  if (pathname.startsWith("/api/"))
    return NextResponse.json(
      { error: { code: "unauthenticated", message: "Sign in first." } },
      { status: 401 },
    );
  const signIn = new URL("/sign-in", request.url);
  signIn.searchParams.set("next", pathname);
  return NextResponse.redirect(signIn);
}

export const config = {
  // Skip Next.js internals and static files (anything with a file extension).
  matcher: ["/((?!_next/|.*\\.\\w+$).*)"],
};
