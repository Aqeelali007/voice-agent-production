import { describe, expect, test, vi } from "vitest";

import {
  generateAction,
  retryAction,
  saveRequirementsAction,
  sendMessageAction,
} from "@/app/(app)/agents/[id]/builder/actions";
import { discover } from "@/server/builder/model";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));
vi.mock("@/server/builder/model", () => ({ discover: vi.fn() }));

// The builder is turned off: server actions are callable by POST, so each one refuses.
describe("the AI builder's server actions", () => {
  const id = crypto.randomUUID();
  const off = { error: "The AI builder is turned off." };

  test("every action refuses before touching the database or the model", async () => {
    const form = new FormData();
    form.set("message", "Hello");
    expect(await sendMessageAction(id, {}, form)).toEqual(off);
    expect(await retryAction(id)).toEqual(off);
    expect(await saveRequirementsAction(id, form)).toEqual(off);
    expect(await generateAction(id)).toEqual(off);
    expect(discover).not.toHaveBeenCalled();
  });
});
