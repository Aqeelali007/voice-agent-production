import { type NextRequest, NextResponse } from "next/server";

import { readSessionToken } from "@/server/runtime/session";

/** The session in the request's bearer token, or undefined if it's missing, forged or expired. */
export const sessionOf = (request: NextRequest) =>
  readSessionToken(
    request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1],
  );

export const fail = (status: number, message: string) =>
  NextResponse.json({ error: { message } }, { status });

export const UNAUTHORIZED = () =>
  fail(401, "This call's session token is missing, invalid or expired.");
