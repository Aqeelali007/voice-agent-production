import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  credentialsConfigured,
  openSecret,
  sealSecret,
} from "@/server/integrations/secrets";

const A = "6f1c1d1e-0000-4000-8000-000000000001";
const B = "6f1c1d1e-0000-4000-8000-000000000002";

beforeEach(() =>
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64")),
);
afterEach(() => vi.unstubAllEnvs());

describe("integration secrets", () => {
  test("a secret comes back only for its own integration and key", () => {
    const sealed = sealSecret("tok_live_123", A);

    expect(sealed).not.toContain("tok_live_123");
    expect(sealSecret("tok_live_123", A)).not.toBe(sealed); // a fresh IV each time
    expect(openSecret(sealed, A)).toBe("tok_live_123");
    expect(openSecret(sealed, B)).toBeUndefined(); // copied onto another integration

    vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
    expect(openSecret(sealed, A)).toBeUndefined(); // another key
  });

  test("a tampered secret is refused", () => {
    const [iv, tag, ciphertext] = sealSecret("tok_live_123", A).split(".");
    const flipped = Buffer.from(ciphertext!, "base64url");
    flipped[0]! ^= 1;
    expect(
      openSecret([iv, tag, flipped.toString("base64url")].join("."), A),
    ).toBeUndefined();
    expect(openSecret("not.a.secret", A)).toBeUndefined();
  });

  test("without a 32-byte key nothing is sealed", () => {
    vi.stubEnv("CREDENTIALS_KEY", Buffer.from("too short").toString("base64"));
    expect(credentialsConfigured()).toBe(false);
    expect(() => sealSecret("x", A)).toThrow(/CREDENTIALS_KEY/);
  });
});
