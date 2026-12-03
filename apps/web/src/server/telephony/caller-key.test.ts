import { afterEach, describe, expect, test, vi } from "vitest";

import { callerKey, rehearsalKey } from "@/server/telephony/caller-key";

const ORG = "11111111-1111-4111-8111-111111111111";

afterEach(() => vi.unstubAllEnvs());

describe("callerKey", () => {
  test("is the same for every spelling of one number, and never contains it", () => {
    vi.stubEnv("RUNTIME_SECRET", "s".repeat(40));
    const key = callerKey(ORG, "+91 98480 12345");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(callerKey(ORG, "919848012345")).toBe(key);
    expect(key).not.toContain("9848012345");
  });

  test("differs by number and by workspace", () => {
    vi.stubEnv("RUNTIME_SECRET", "s".repeat(40));
    expect(callerKey(ORG, "+919848012345")).not.toBe(
      callerKey(ORG, "+919848012346"),
    );
    expect(callerKey(ORG, "+919848012345")).not.toBe(
      callerKey("22222222-2222-4222-8222-222222222222", "+919848012345"),
    );
  });

  test("is undefined without a usable number or a secret, so callers must refuse", () => {
    vi.stubEnv("RUNTIME_SECRET", "s".repeat(40));
    expect(callerKey(ORG, undefined)).toBeUndefined();
    expect(callerKey(ORG, "12")).toBeUndefined();
    vi.stubEnv("RUNTIME_SECRET", "short");
    expect(callerKey(ORG, "+919848012345")).toBeUndefined();
  });
});

describe("rehearsalKey", () => {
  const USER = "33333333-3333-4333-8333-333333333333";

  test("belongs to one tester in one workspace and never equals a phone caller's key", () => {
    vi.stubEnv("RUNTIME_SECRET", "s".repeat(40));
    const key = rehearsalKey(ORG, USER);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(rehearsalKey(ORG, USER)).toBe(key);
    expect(rehearsalKey(ORG, "44444444-4444-4444-8444-444444444444")).not.toBe(
      key,
    );
    expect(rehearsalKey("22222222-2222-4222-8222-222222222222", USER)).not.toBe(
      key,
    );
    expect(key).not.toBe(callerKey(ORG, "+919848012345"));
  });

  test("is undefined without a usable secret", () => {
    vi.stubEnv("RUNTIME_SECRET", "short");
    expect(rehearsalKey(ORG, USER)).toBeUndefined();
  });
});
