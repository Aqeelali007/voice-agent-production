import { beforeEach, describe, expect, test, vi } from "vitest";

import { requireOrg } from "@/server/tenancy";

import { GET } from "./route";

vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));

const get = (sound: string) =>
  GET(new Request("http://x") as never, { params: Promise.resolve({ sound }) });

describe("GET /api/ambience/[sound]", () => {
  beforeEach(() => {
    vi.mocked(requireOrg)
      .mockReset()
      .mockResolvedValue({} as never);
  });

  test.each(["call_center", "general_store", "hotel", "office", "quiet"])(
    "serves %s as cached audio",
    async (sound) => {
      const res = await get(sound);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("audio/mpeg");
      expect(res.headers.get("cache-control")).toContain("max-age");
      await res.body?.cancel();
    },
  );

  test.each([
    "beach",
    "../../.env",
    "call center.mp3",
    "..%2F..%2F.env",
    "",
    "__proto__",
    "toString",
  ])("refuses %j", async (sound) => {
    expect((await get(sound)).status).toBe(404);
  });

  test("refuses signed-out users without serving anything", async () => {
    vi.mocked(requireOrg).mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(get("hotel")).rejects.toThrow("NEXT_REDIRECT");
  });
});
