import { redirect } from "next/navigation";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { overLimit } from "@/server/rate-limit";
import { confirmKyc } from "@/server/telephony/numbers";

import { GET } from "./route";

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/server/rate-limit", () => ({ overLimit: vi.fn() }));
vi.mock("@/server/telephony/numbers", () => ({ confirmKyc: vi.fn() }));
vi.mock("@/server/tenancy", () => ({
  requireOrg: vi.fn(async () => ({ organizationId: "org-1", userId: "u-1" })),
}));

beforeEach(() => vi.clearAllMocks());

describe("back from Vobiz's verification page", () => {
  test("checks the workspace's verification, then opens Phone numbers", async () => {
    vi.mocked(overLimit).mockResolvedValue(undefined);
    await GET();
    expect(overLimit).toHaveBeenCalledWith("telephony.kyc", "u-1");
    expect(confirmKyc).toHaveBeenCalledWith("org-1");
    expect(redirect).toHaveBeenCalledWith("/numbers");
  });

  test("over the limit it skips the check but still opens Phone numbers", async () => {
    vi.mocked(overLimit).mockResolvedValue("Too many tries.");
    await GET();
    expect(confirmKyc).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith("/numbers");
  });
});
