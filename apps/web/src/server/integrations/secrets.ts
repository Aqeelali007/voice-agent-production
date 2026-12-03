import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { z } from "zod";

import { env } from "@/env";

// Integration secrets (tokens, API keys) are encrypted with AES-256-GCM under CREDENTIALS_KEY (32 random
// bytes, base64, in the repo's .env). Each one is bound to its integration's id, so a stored secret can't
// be copied onto another integration and decrypted there.

/** The key, or undefined when CREDENTIALS_KEY is missing or isn't 32 bytes. */
function key() {
  const value = env("CREDENTIALS_KEY");
  const bytes = value ? Buffer.from(value, "base64") : undefined;
  return bytes?.length === 32 ? bytes : undefined;
}

export const credentialsConfigured = () => key() !== undefined;

export const CREDENTIALS_HELP =
  "Saving tokens and keys needs CREDENTIALS_KEY in the repo's .env: 32 random bytes in base64, for example from " +
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))". Restart the dashboard after adding it.`;

export function sealSecret(plain: string, integrationId: string) {
  const k = key();
  if (!k) throw new Error(CREDENTIALS_HELP);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv).setAAD(
    Buffer.from(integrationId),
  );
  const ciphertext = Buffer.concat([
    cipher.update(plain, "utf8"),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), ciphertext]
    .map((b) => b.toString("base64url"))
    .join(".");
}

/** The secret, or undefined if it can't be decrypted (another key, another integration, or tampered). */
export function openSecret(sealed: string, integrationId: string) {
  const k = key();
  const parts = sealed.split(".");
  if (parts.length !== 3) return undefined;
  const [iv, tag, ciphertext] = parts.map((part) =>
    Buffer.from(part, "base64url"),
  );
  if (!k || !iv || iv.length !== 12 || !tag || tag.length !== 16 || !ciphertext)
    return undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, iv, {
      authTagLength: 16, // a shortened tag would weaken the tamper check
    })
      .setAAD(Buffer.from(integrationId))
      .setAuthTag(tag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return undefined;
  }
}

const OAuthTokenBundle = z.strictObject({
  version: z.literal(1),
  accessToken: z
    .string()
    .trim()
    .min(1, "An access token is required.")
    .max(16384),
  refreshToken: z.string().trim().min(1).max(16384).nullable(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  scopes: z
    .array(z.string().trim().min(1).max(1000))
    .max(200)
    .refine((scopes) => new Set(scopes).size === scopes.length, {
      message: "OAuth scopes must not be repeated.",
    }),
});

export type OAuthTokenBundle = z.infer<typeof OAuthTokenBundle>;
export type OAuthTokenBundleInput = Omit<OAuthTokenBundle, "version">;

/** Encrypts a strictly versioned OAuth token bundle under the integration/connection id binding. */
export function sealOAuthTokenBundle(
  bundle: OAuthTokenBundleInput,
  integrationId: string,
) {
  const parsed = OAuthTokenBundle.safeParse({ version: 1, ...bundle });
  if (!parsed.success)
    throw new Error(
      parsed.error.issues[0]?.message ?? "The OAuth token bundle is invalid.",
    );
  return sealSecret(JSON.stringify(parsed.data), integrationId);
}

/** A valid OAuth bundle, or undefined for legacy/custom secrets, tampering, wrong bindings, or versions. */
export function openOAuthTokenBundle(
  sealed: string,
  integrationId: string,
): OAuthTokenBundle | undefined {
  const plain = openSecret(sealed, integrationId);
  if (!plain) return undefined;
  try {
    const parsed = OAuthTokenBundle.safeParse(JSON.parse(plain));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
