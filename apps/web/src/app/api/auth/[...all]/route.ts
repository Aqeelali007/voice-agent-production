import { toNextJsHandler } from "better-auth/next-js";

import { auth } from "@/server/auth";

// Google sign-in, the OAuth callback (/api/auth/callback/google), session and sign-out.
export const { GET, POST } = toNextJsHandler(auth);
