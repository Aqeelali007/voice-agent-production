import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/** Browser side of Better Auth: same origin as the app, so no base URL. */
export const authClient = createAuthClient({ plugins: [organizationClient()] });
