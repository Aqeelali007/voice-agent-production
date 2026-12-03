import { redirect } from "next/navigation";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { checkVoicelinkKyc } from "@/server/telephony/voicelink-numbers";

import { GET } from "./route";

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/server/telephony/voicelink-numbers", () => ({
  checkVoicelinkKyc: vi.fn(),
}));
vi.mock("@/server/tenancy", () => ({
  requireOrg: vi.fn(async () => ({ organizationId: "org-1", userId: "u-1" })),
}));

beforeEach(() => vi.clearAllMocks());

describe("back from DigiLocker through VoiceLink", () => {
  test("re-checks the workspace's KYC status, ignoring the query, then opens Phone numbers", async () => {
    await GET();
    expect(checkVoicelinkKyc).toHaveBeenCalledWith({
      organizationId: "org-1",
      userId: "u-1",
    });
    expect(redirect).toHaveBeenCalledWith("/numbers");
  });
});
