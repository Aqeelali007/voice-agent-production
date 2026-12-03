import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  getVoicelinkLine,
  voicelinkProblem,
} from "@/server/telephony/voicelink-numbers";
import { syncVoicelinkNumbers } from "@/server/telephony/voicelink-sync";
import { requireOrg } from "@/server/tenancy";

import { VoicelinkLine } from "./voicelink-line";

vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));
vi.mock("@/server/telephony/voicelink-numbers", () => ({
  checkVoicelinkKyc: vi.fn(),
  getVoicelinkLine: vi.fn(),
  pickedPrice: vi.fn(),
  voicelinkProblem: vi.fn(),
}));
vi.mock("@/server/telephony/voicelink-sync", () => ({
  syncVoicelinkNumbers: vi.fn(async () => ({})),
}));
vi.mock("@/server/billing/credits", () => ({ creditBalance: vi.fn() }));
vi.mock("@/app/(app)/settings/actions", () => ({
  releaseManagedNumberAction: vi.fn(),
  retryNumberSetupAction: vi.fn(),
}));
vi.mock("@/app/(app)/settings/voicelink-forms", () => ({
  BuyVoicelink: () => null,
  CheckNow: () => null,
  KycWizard: () => null,
  VoicelinkPicker: () => <p>picker</p>,
  RefreshNumbers: ({ label = "Refresh numbers" }) => <button>{label}</button>,
}));
vi.mock("@/components/confirm-button", () => ({
  ConfirmButton: ({ label }: { label: string }) => <button>{label}</button>,
}));

const render = async () => renderToStaticMarkup(await VoicelinkLine());
const account = {
  kycStatus: "completed" as const,
  kycStep: null,
  email: null,
  pickedNumber: null,
  handled: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue({
    organizationId: "org",
    userId: "user",
    role: "owner",
  });
  vi.mocked(voicelinkProblem).mockReturnValue(undefined);
});

describe("VoiceLink numbers", () => {
  test("no client yet: nothing assigned, and the way to buy one", async () => {
    vi.mocked(getVoicelinkLine).mockResolvedValue({
      account: null,
      numbers: [],
    });
    const html = await render();
    expect(html).toContain("No numbers assigned yet");
    expect(html).toContain("Buy a number");
    expect(html).toContain("picker");
    expect(html).not.toContain("Refresh numbers");
  });

  test("syncs on the visit; a platform-assigned number has Retry setup, no Give back, no rent", async () => {
    vi.mocked(getVoicelinkLine).mockResolvedValue({
      account,
      numbers: [
        {
          id: "n",
          number: "+917000000001",
          agent: null,
          managed: false,
          status: "pending",
          monthlyPaise: null,
          paidThrough: null,
        },
      ],
    });
    const html = await render();
    expect(syncVoicelinkNumbers).toHaveBeenCalledOnce();
    expect(html).toContain("Needs a call channel");
    expect(html).toContain("Retry setup");
    expect(html).toContain("no monthly rent");
    expect(html).toContain("Refresh numbers");
    expect(html).not.toMatch(/Give back|Renews|No numbers assigned/);
  });
});
