import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { numbersProblem, refreshKyc } from "@/server/telephony/numbers";

import {
  getPhoneLine,
  routingReady,
  telephonyProblem,
  vobizUrls,
} from "@/server/telephony/telephony";
import { requireOrg } from "@/server/tenancy";

import { PhoneLine } from "./phone-line";
import { type NumberList, withPage } from "./phone-line-forms";

const owner = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};
const URLS = {
  answer: "https://app.example.com/api/telephony/vobiz/answer",
  hangup: "https://app.example.com/api/telephony/vobiz/hangup",
};

vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));
vi.mock("@/server/telephony/telephony", () => ({
  getPhoneLine: vi.fn(),
  routingReady: vi.fn(),
  telephonyProblem: vi.fn(),
  vobizUrls: vi.fn(),
  ROUTING_HELP: "Incoming calls can't be routed yet.",
}));
vi.mock("@/server/telephony/numbers", () => ({
  numbersProblem: vi.fn(),
  refreshKyc: vi.fn(),
}));
vi.mock("@/server/billing/credits", () => ({
  creditBalance: vi.fn(async () => 50_000),
}));
vi.mock("@/app/(app)/settings/actions", () => ({
  connectVobizAction: vi.fn(),
  disconnectVobizAction: vi.fn(),
  addPhoneNumberAction: vi.fn(),
  removePhoneNumberAction: vi.fn(),
  startNumberSetupAction: vi.fn(),
  findNumbersAction: vi.fn(),
  buyNumberAction: vi.fn(),
  retryNumberSetupAction: vi.fn(),
  releaseManagedNumberAction: vi.fn(),
}));
vi.mock("@/components/confirm-button", () => ({
  ConfirmButton: ({ label }: { label: string }) => <button>{label}</button>,
}));

const OWN = {
  managed: false,
  status: "active" as const,
  monthlyPaise: null,
  paidThrough: null,
};

const render = async () => renderToStaticMarkup(await PhoneLine());

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue(owner);
  vi.mocked(routingReady).mockResolvedValue(true);
  vi.mocked(telephonyProblem).mockReturnValue(undefined);
  vi.mocked(vobizUrls).mockReturnValue(URLS);
  vi.mocked(numbersProblem).mockReturnValue(undefined);
  vi.stubEnv("NUMBER_MONTHLY_PRICE_PAISE", "30000");
  vi.mocked(getPhoneLine).mockResolvedValue({
    account: {
      authId: "MA_TEST01",
      managed: false,
      kycStatus: "none",
      updatedAt: new Date(),
    },
    numbers: [
      {
        ...OWN,
        id: "n1",
        number: "+918048123456",
        agentId: "a1",
        agent: "Front desk",
      },
      { ...OWN, id: "n2", number: "+918048123457", agentId: null, agent: null },
    ],
  });
});

describe("Settings: Phone line", () => {
  test("owners connect the account with a write-only token and see what to paste into Vobiz", async () => {
    const html = await render();

    expect(html).toContain("Phone line (Vobiz)");
    expect(html).toContain("Connected");
    expect(html).toContain('value="MA_TEST01"');
    const token = html.match(/<input[^>]*name="authToken"[^>]*>/)![0];
    expect(token).toContain('type="password"');
    expect(token).toContain('placeholder="Saved"');
    expect(token).not.toContain("value=");
    expect(html).toContain(URLS.answer);
    expect(html).toContain(URLS.hangup);
    expect(html).toContain("Copy the Answer URL (method POST)");
    expect(html).toContain("create an Application");
    expect(html).toContain("paid Vobiz account");
    expect(html).toContain("Answered by Front desk");
    expect(html).toContain("No agent on it");
    expect(html).toContain("Add number");
    expect(html).toContain("Disconnect");
    expect(html).toContain("Remove");
  });

  test("missing settings and routing say what to set up", async () => {
    vi.mocked(telephonyProblem).mockReturnValue(
      "The phone line isn't set up yet. Add PUBLIC_BASE_URL.",
    );
    vi.mocked(vobizUrls).mockReturnValue(undefined);
    vi.mocked(routingReady).mockResolvedValue(false);
    const html = await render();
    expect(html).toContain(
      "The phone line isn&#x27;t set up yet. Add PUBLIC_BASE_URL.",
    );
    expect(html).toContain("once PUBLIC_BASE_URL");
    expect(html).toContain("Incoming calls can&#x27;t be routed yet.");
  });

  test("members see the line but can't change it", async () => {
    vi.mocked(requireOrg).mockResolvedValue({ ...owner, role: "member" });
    const html = await render();
    expect(html).toContain("owners and admins manage it");
    expect(html).not.toContain("authToken");
    expect(html).not.toContain("Add number");
    expect(html).not.toContain("Disconnect");
    expect(html).not.toContain(">Remove<");
  });

  test("before connecting, the token is asked for and numbers can't be added", async () => {
    vi.mocked(getPhoneLine).mockResolvedValue({ account: null, numbers: [] });
    const html = await render();
    expect(html).toContain("Not connected");
    expect(html).toContain(">Connect<");
    expect(html).toContain("No numbers yet.");
    expect(html).not.toContain("Add number");
  });

  test("without a line, getting a number comes first and your own Vobiz account is the advanced option", async () => {
    vi.mocked(getPhoneLine).mockResolvedValue({ account: null, numbers: [] });
    const html = await render();
    expect(html.indexOf("Get a number")).toBeLessThan(
      html.indexOf("I have my own Vobiz account"),
    );
    expect(html).toContain("<details");
    expect(html).toContain("Your workspace is verified with Vobiz (KYC).");
    expect(html).toContain(
      "stops working (no longer yours) if your credits can&#x27;t cover the rent",
    );
  });

  test("until it's set up, getting a number says what's missing", async () => {
    vi.mocked(getPhoneLine).mockResolvedValue({ account: null, numbers: [] });
    vi.mocked(numbersProblem).mockReturnValue(
      "Getting a number isn't set up yet. Add NUMBER_MONTHLY_PRICE_PAISE.",
    );
    const html = await render();
    expect(html).toContain("Add NUMBER_MONTHLY_PRICE_PAISE");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Get a number/);
  });

  const managed = (kycStatus: "pending" | "completed") =>
    vi.mocked(getPhoneLine).mockResolvedValue({
      account: {
        authId: "SA_TEST01",
        managed: true,
        kycStatus,
        updatedAt: new Date(),
      },
      numbers: [
        {
          id: "n1",
          number: "+918048123456",
          agentId: "a1",
          agent: "Front desk",
          managed: true,
          status: "active",
          monthlyPaise: 12_000,
          paidThrough: new Date("2026-12-23T10:00:00Z"),
        },
        {
          id: "n2",
          number: "+918048123457",
          agentId: null,
          agent: null,
          managed: true,
          status: "setup_failed",
          monthlyPaise: 12_000,
          paidThrough: new Date("2026-12-23T10:00:00Z"),
        },
      ],
    });

  test("a line from us shows verification, renewals, retry and giving back, the flat price, and no Vobiz console steps", async () => {
    managed("completed");
    const html = await render();
    expect(html).toContain("Verified");
    expect(html).toContain("Renews 23 Dec 2026 for ₹120");
    expect(html).toContain("Retry setup");
    expect(html).toContain(">Give back<");
    expect(html).toContain("Filter by digits");
    expect(html).toContain("Every number is ₹300 a month, no setup fee.");
    expect(html).not.toContain("Min price"); // no price range filter
    expect(html).toContain("Loading numbers…"); // the first page loads on its own, nothing typed
    expect(html).toContain("₹500"); // the balance
    expect(html).not.toContain("Set up Vobiz");
    expect(html).not.toContain("Disconnect");
    expect(html).not.toContain("authToken");
  });

  test("before Vobiz verifies the workspace, it offers to continue and hides the picker", async () => {
    managed("pending");
    const html = await render();
    expect(html).toContain("Verification pending");
    expect(html).toContain("Continue verification");
    expect(html).not.toContain("Filter by digits");
    // Vobiz is re-checked before the line is read, so a finished verification shows at once.
    expect(refreshKyc).toHaveBeenCalledWith(owner);
    expect(vi.mocked(refreshKyc).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(getPhoneLine).mock.invocationCallOrder[0]!,
    );
  });

  test("members see a line from us but can't verify, buy, retry or release", async () => {
    managed("completed");
    vi.mocked(requireOrg).mockResolvedValue({ ...owner, role: "member" });
    const html = await render();
    expect(html).not.toContain("Filter by digits");
    expect(html).not.toContain("Retry setup");
    expect(html).not.toContain(">Give back<");
  });

  test("a line from us with no numbers yet can be disconnected, to bring your own", async () => {
    vi.mocked(getPhoneLine).mockResolvedValue({
      account: {
        authId: "SA_TEST01",
        managed: true,
        kycStatus: "pending",
        updatedAt: new Date(),
      },
      numbers: [],
    });
    expect(await render()).toContain("Disconnect");
    vi.mocked(requireOrg).mockResolvedValue({ ...owner, role: "member" });
    expect(await render()).not.toContain("Disconnect");
  });
});

describe("Browsing numbers in stock", () => {
  const sale = (e164: string) => ({ e164 });
  const all = { search: "" };
  const start: NumberList = {
    numbers: [],
    more: false,
    page: 0,
    added: 0,
    filter: all,
  };

  test("a first page replaces the list, show more appends without repeats", () => {
    const one = withPage(start, all, 1, {
      numbers: [sale("+911"), sale("+912")],
      more: true,
    });
    expect(one).toEqual({
      numbers: [sale("+911"), sale("+912")],
      more: true,
      page: 1,
      added: 2,
      filter: all,
    });
    const two = withPage(one, all, 2, {
      numbers: [sale("+912"), sale("+913")],
      more: false,
    });
    expect(two.numbers.map((n) => n.e164)).toEqual(["+911", "+912", "+913"]);
    expect(two).toMatchObject({ more: false, page: 2, added: 1 });
    // A digits filter, or clearing it, starts over at its first page.
    const cheap = { search: "80" };
    expect(
      withPage(two, cheap, 1, { numbers: [sale("+9180")], more: false }),
    ).toEqual({
      numbers: [sale("+9180")],
      more: false,
      page: 1,
      added: 1,
      filter: cheap,
    });
  });

  test("a later page with nothing still free adds nothing but keeps show more", () => {
    const cheap = { search: "80" };
    const one = withPage(start, cheap, 1, { numbers: [], more: true });
    expect(one).toMatchObject({ numbers: [], more: true, page: 1, added: 0 });
    const two = withPage(one, cheap, 2, {
      numbers: [sale("+911")],
      more: true,
    });
    expect(two).toMatchObject({ page: 2, added: 1, filter: cheap });
    expect(withPage(two, cheap, 3, { numbers: [], more: true })).toMatchObject({
      numbers: [sale("+911")],
      page: 3,
      added: 0,
    });
  });

  test("a failed later page keeps the list; a failed first page clears it", () => {
    const one = withPage(start, all, 1, {
      numbers: [sale("+911")],
      more: true,
    });
    expect(withPage(one, all, 2, { error: "Vobiz is down." })).toEqual({
      ...one,
      error: "Vobiz is down.",
    });
    const eighty = { ...all, search: "80" };
    expect(withPage(one, eighty, 1, { error: "Vobiz is down." })).toEqual({
      ...start,
      filter: eighty,
      error: "Vobiz is down.",
    });
  });
});
