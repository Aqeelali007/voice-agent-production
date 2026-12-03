import { revalidatePath } from "next/cache";
import { describe, expect, test, vi } from "vitest";

import { assignPhoneNumberAction } from "./actions";

// Putting an agent on a number changes what Phone numbers and the other agents' Answer calls tabs show too.
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn(async () => ({})) }));
vi.mock("@/server/telephony/outbound", () => ({ placeCall: vi.fn() }));
vi.mock("@/server/telephony/telephony", () => ({
  assignPhoneNumber: vi.fn(async () => ({})),
}));

describe("assigning a number", () => {
  test("refreshes every page that shows numbers", async () => {
    const id = "7b0c8a52-3d1e-4f6a-9b2c-1d2e3f4a5b6c";
    expect(await assignPhoneNumberAction(id, "")).toEqual({ saved: true });
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });
});
