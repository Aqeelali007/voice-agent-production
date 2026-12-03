import { afterEach, describe, expect, it, vi } from "vitest";

import {
  shapeOf,
  unassignFromSubAccount,
} from "@/server/telephony/vobiz-partner";

describe("shapeOf", () => {
  it("shows structure, booleans and enum-like values, never other strings", () => {
    const shape = shapeOf({
      data: {
        sub_account_id: "SA_SECRET1",
        overall_status: "verified",
        kyc_calls_blocked: false,
        verifications: { pan: "verified" },
        verified_data: { pan_number: "ABCDE1234F", name: "Some Person" },
        items: [{ kyc_type: "individual" }],
      },
    });
    expect(shape).toBe(
      '{data: {sub_account_id: string, overall_status: "verified", kyc_calls_blocked: false, ' +
        "verifications: {pan: string}, verified_data: {pan_number: string, name: string}, " +
        'items: [1 × {kyc_type: "individual"}]}}',
    );
    expect(shape).not.toMatch(/ABCDE1234F|Some Person|SA_SECRET1/);
  });

  it("says when the reply wasn't JSON", () => {
    expect(shapeOf(undefined)).toBe("not JSON");
  });
});

describe("unassignFromSubAccount", () => {
  const NUMBER = "+918050000001";
  const PARENT = "MA_PARENT01";
  const SUB = "SA_TEST1";

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Vobiz answers the DELETE with `status` (none: no reply) and then lists `items` (none: the list fails). */
  async function unassign(status: number | undefined, items?: unknown[]) {
    vi.stubEnv("VOBIZ_PARENT_AUTH_ID", PARENT);
    vi.stubEnv("VOBIZ_PARENT_AUTH_TOKEN", "parent-token-0123456789abcdef");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "DELETE")
        return Response.json(items ? { items } : {}, {
          status: items ? 200 : 500,
        });
      if (!status) throw new TypeError("fetch failed");
      return new Response(null, { status });
    });
    vi.stubGlobal("fetch", fetch);
    const unlinked = await unassignFromSubAccount(NUMBER, SUB);
    return { unlinked, reads: fetch.mock.calls.length - 1 };
  }
  const ownedBy = (account_id: unknown) => [{ e164: NUMBER, account_id }];

  it.each([
    [404, true],
    [500, false],
    [503, false],
    [401, false],
    [429, false],
    [400, false],
  ])(
    "a number missing from the list after a %i: unlinked is %s",
    async (status, unlinked) => {
      expect(await unassign(status, [])).toEqual({ unlinked, reads: 1 });
    },
  );

  it.each([
    ["the parent", true, PARENT],
    ["another account", true, "SA_OTHER"],
    ["this sub-account", false, SUB],
    ["an owner we can't read", false, 12345],
  ])(
    "after any refusal, a number the list shows with %s: unlinked is %s",
    async (_who, unlinked, owner) => {
      for (const status of [404, 500, 401, 429])
        expect(await unassign(status, ownedBy(owner))).toEqual({
          unlinked,
          reads: 1,
        });
    },
  );

  it("stays linked while the list can't be read, even after a 404", async () => {
    for (const status of [404, 500, 401, 429])
      expect((await unassign(status)).unlinked).toBe(false);
  });

  it("stays linked during the cool-off (409) or without a reply, without reading the list", async () => {
    for (const status of [409, undefined])
      expect(await unassign(status, [])).toEqual({ unlinked: false, reads: 0 });
  });

  it("is unlinked once Vobiz says so", async () => {
    expect(await unassign(204)).toEqual({ unlinked: true, reads: 0 });
  });
});
