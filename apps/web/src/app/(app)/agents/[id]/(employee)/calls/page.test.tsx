import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { getAgent } from "@/server/agents/agents";
import { listCalls } from "@/server/calls/calls";
import { outboundProblem } from "@/server/telephony/outbound";
import { agentPhoneNumbers } from "@/server/telephony/telephony";
import { requireOrg } from "@/server/tenancy";

import { AnswerCalls } from "./page";

const id = "11111111-1111-4111-8111-111111111111";
const other = "33333333-3333-4333-8333-333333333333";
const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "member",
};

vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));
vi.mock("@/server/agents/agents", () => ({ getAgent: vi.fn() }));
vi.mock("@/server/telephony/telephony", () => ({ agentPhoneNumbers: vi.fn() }));
vi.mock("@/app/(app)/agents/[id]/(employee)/calls/actions", () => ({
  assignPhoneNumberAction: vi.fn(),
  placeCallAction: vi.fn(),
}));
vi.mock("@/server/telephony/outbound", () => ({
  outboundProblem: vi.fn(),
}));
vi.mock("@/server/calls/calls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/calls/calls")>()),
  listCalls: vi.fn(),
}));

const call = (channel: "phone" | "browser", n: number) => ({
  id: `${n}1111111-1111-4111-8111-111111111111`,
  agentId: id,
  agent: "Front desk",
  version: 2,
  user: "Asha",
  channel,
  mode: "voice",
  status: "ended",
  outcome: "ended",
  language: "en-IN",
  startedAt: new Date("2026-11-21T10:00:00Z"),
  endedAt: new Date("2026-11-21T10:01:00Z"),
  matching: 2,
});

function agent(status: string) {
  return {
    agent: { id, name: "Front desk", status, deployedVersionId: "v2" },
    versions: [{ id: "v2", number: 2 }],
    spec: null,
  } as unknown as Awaited<ReturnType<typeof getAgent>>;
}

const render = async () =>
  renderToStaticMarkup(await AnswerCalls({ params: Promise.resolve({ id }) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue(scope);
  vi.mocked(getAgent).mockResolvedValue(agent("ONLINE"));
  vi.mocked(listCalls).mockResolvedValue([
    call("phone", 1),
    call("browser", 2),
  ] as Awaited<ReturnType<typeof listCalls>>);
  vi.mocked(agentPhoneNumbers).mockResolvedValue({
    managed: false,
    assigned: {
      id: "n1",
      number: "+918048123456",
      agentId: id,
      agent: "Front desk",
      provider: "vobiz",
    },
    numbers: [
      {
        id: "n1",
        number: "+918048123456",
        agentId: id,
        agent: "Front desk",
        provider: "vobiz",
      },
      {
        id: "n2",
        number: "+918048123457",
        agentId: other,
        agent: "Sales",
        provider: "vobiz",
      },
      {
        id: "n3",
        number: "+918048123458",
        agentId: null,
        agent: null,
        provider: "vobiz",
      },
    ],
    inUse: { version: 2, transfersTo: "••••5678" },
  });
});

describe("the agent's Answer calls tab", () => {
  test("picks one of the workspace's numbers; another agent's number can't be picked", async () => {
    const html = await render();

    expect(agentPhoneNumbers).toHaveBeenCalledWith(scope, id);
    expect(html).toContain("Answers calls to");
    expect(html).toMatch(/value="n1" selected="">\+918048123456<\/option>/);
    expect(html).toMatch(
      /value="n2" disabled="">\+918048123457 \(answered by Sales\)<\/option>/,
    );
    expect(html).toMatch(/value="n3">\+918048123458<\/option>/);
    expect(html).toContain("No number");
    expect(html).toContain(
      "answers only while this agent is online, with the version in use (version 2)",
    );
    expect(html).toContain("online now");
    expect(html).toContain(
      "Version 2, in use, hands calls to a person at ••••5678.",
    ); // what putting it on a number will dial
  });

  test("says calls are hung up while the agent is offline", async () => {
    vi.mocked(getAgent).mockResolvedValue(agent("OFFLINE"));
    expect(await render()).toContain(
      "offline now, so calls to its number are hung up",
    );
  });

  test("without numbers it points to Phone numbers", async () => {
    vi.mocked(agentPhoneNumbers).mockResolvedValue({
      managed: false,
      assigned: null,
      numbers: [],
      inUse: null,
    });
    const html = await render();
    expect(html).toContain("No phone numbers yet");
    expect(html).toContain('href="/numbers"');
    expect(html).not.toContain("Answers calls to");
  });

  test("each call in the log is marked Phone or Test", async () => {
    const html = await render();
    expect(html).toMatch(/>Phone<\/span>.*Phone call/);
    expect(html).toMatch(/>Test<\/span>.*Test call, by voice/);
  });

  test("the Call a number card calls from the agent's number and needs consent", async () => {
    const html = await render();
    expect(outboundProblem).toHaveBeenCalledWith(scope, {
      hasNumber: true,
      online: true,
    });
    expect(html).toContain("Call a number");
    expect(html).toContain("The call comes from +918048123456.");
    expect(html).toContain("I have this person&#x27;s consent to be called");
    expect(html).toContain("140-series numbers");
    expect(html).toMatch(
      /<button[^>]*type="submit"[^>]*disabled=""[^>]*>Call</,
    ); // until consent and a number
  });

  test("the Call a number card is disabled with the reason", async () => {
    vi.mocked(outboundProblem).mockReturnValue(
      "Put the agent online first: its calls are answered by the version in use.",
    );
    const html = await render();
    expect(html).toContain("Put the agent online first");
    expect(html).toMatch(/<input[^>]*id="call-to"[^>]*disabled=""/);
  });

  test("a member sees why they can't change the agent's number", async () => {
    const html = await render(); // the test scope is a member
    expect(html).toContain(
      "Only the workspace&#x27;s owners and admins can change the agent&#x27;s number.",
    );
    expect(html).toMatch(/<select[^>]*disabled=""/);
    vi.mocked(requireOrg).mockResolvedValue({ ...scope, role: "admin" });
    expect(await render()).not.toContain("can change the agent&#x27;s number");
  });
});
