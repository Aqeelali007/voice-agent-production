import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { findNumbers, startNumberSetup } from "@/server/telephony/numbers";

import {
  addPhoneNumberAction,
  buyNumberAction,
  connectVobizAction,
  disconnectVobizAction,
  findNumbersAction,
  releaseManagedNumberAction,
  removePhoneNumberAction,
  retryNumberSetupAction,
  startNumberSetupAction,
} from "./actions";

// Every action that changes the workspace's numbers refreshes every page that shows them (Phone numbers, each
// agent's Answer calls tab), not only the page it was used on.
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/server/auth", () => ({ auth: { api: {} } }));
vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn(async () => ({})) }));
vi.mock("@/server/workspace", () => ({ setCallRetention: vi.fn() }));
vi.mock("@/server/telephony/numbers", () => ({
  buyNumber: vi.fn(async () => ({ error: "Vobiz is down." })),
  findNumbers: vi.fn(),
  releaseManagedNumber: vi.fn(async () => ({})),
  retryNumberSetup: vi.fn(async () => ({})),
  startNumberSetup: vi.fn(),
}));
vi.mock("@/server/telephony/telephony", () => ({
  addPhoneNumber: vi.fn(async () => ({})),
  connectVobiz: vi.fn(async () => ({})),
  disconnectVobiz: vi.fn(async () => ({})),
  removePhoneNumber: vi.fn(async () => ({})),
}));

const ID = "7b0c8a52-3d1e-4f6a-9b2c-1d2e3f4a5b6c";
const form = new FormData();

beforeEach(() => vi.clearAllMocks());

describe("number actions refresh every page that shows numbers", () => {
  test.each([
    ["connect Vobiz", () => connectVobizAction({}, form)],
    ["disconnect", () => disconnectVobizAction()],
    ["add a number", () => addPhoneNumberAction({}, form)],
    ["remove a number", () => removePhoneNumberAction(ID)],
    ["buy (even when it fails)", () => buyNumberAction("+918048123456", 100)],
    ["retry setup", () => retryNumberSetupAction(ID)],
    ["release", () => releaseManagedNumberAction(ID)],
  ])("%s", async (_, act) => {
    await act();
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  test("getting a number that fails after the account was opened", async () => {
    vi.mocked(startNumberSetup).mockResolvedValue({ error: "Vobiz is down." });
    expect(await startNumberSetupAction()).toEqual({ error: "Vobiz is down." });
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
    expect(redirect).not.toHaveBeenCalled();
  });
});

test("browsing numbers passes the filter and page through", async () => {
  vi.mocked(findNumbers).mockResolvedValue({ numbers: [], more: false });
  expect(await findNumbersAction("", 2)).toEqual({ numbers: [], more: false });
  expect(findNumbers).toHaveBeenCalledWith({}, "", 2);
  await findNumbersAction("80", 3);
  expect(findNumbers).toHaveBeenLastCalledWith({}, "80", 3);
});
