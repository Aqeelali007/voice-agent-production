import { beforeEach, describe, expect, test, vi } from "vitest";

import { saveRequirementsAction } from "@/app/(app)/agents/[id]/builder/actions";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getBuilder, startBuilder } from "@/server/builder/builder";
import { discover } from "@/server/builder/model";
import { EMPTY_REQUIREMENTS } from "@/server/builder/schemas";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, requireOrg } from "@/server/tenancy";

// The form's save action, with the session and the model stubbed: what it parses, and what it refuses.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/server/tenancy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/tenancy")>()),
  requireOrg: vi.fn(),
}));
vi.mock("@/server/builder/model", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/builder/model")>()),
  discover: vi.fn(),
}));

let scope: OrgScope;
let agentId: string;

beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  scope = { userId: user!.id, ...(await startingOrganization(user!.id)) };
  vi.mocked(requireOrg).mockResolvedValue(scope);
  vi.mocked(discover).mockResolvedValue({
    requirements: { ...EMPTY_REQUIREMENTS, business_name: "Lakshmi Gas" },
    missing: [],
    ready: false,
    reply: "What should it do?",
  });
  ({ agentId } = await startBuilder(scope, {
    type: null,
    description: "Gas supplier",
  }));
});

const form = (fields: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields))
    for (const v of [value].flat()) data.append(key, v);
  return data;
};
const stored = async () =>
  (await getBuilder(scope, agentId))!.session.requirements;

describe("saving the requirements form", () => {
  test("text, one-per-line lists, hours and languages are read; the main language isn't also an other one", async () => {
    expect(
      await saveRequirementsAction(
        agentId,
        form({
          business_name: " Sri Lakshmi Gas ",
          purpose: "",
          faqs: "Do you deliver on Sunday?\n\n  Is there a deposit?  ",
          opening_hours: "Mon–Sat 09:00–18:00",
          primary_language: "te-IN",
          other_languages: ["te-IN", "en-IN"],
          language_switching: "on",
          max_call_minutes: "8",
        }),
      ),
    ).toEqual({ saved: true });
    expect(await stored()).toMatchObject({
      business_name: "Sri Lakshmi Gas",
      purpose: null,
      faqs: ["Do you deliver on Sunday?", "Is there a deposit?"],
      opening_hours: [{ days: "Mon–Sat", opens: "09:00", closes: "18:00" }],
      primary_language: "te-IN",
      other_languages: ["en-IN"],
      language_switching: true,
      max_call_minutes: 8,
    });
  });

  test("a line of opening hours that can't be read is refused, and nothing is saved", async () => {
    expect(
      await saveRequirementsAction(
        agentId,
        form({ business_name: "Changed", opening_hours: "weekdays" }),
      ),
    ).toEqual({
      error: "Write each line of opening hours like: Mon–Sat 09:00–18:00",
    });
    expect((await stored()).business_name).toBe("Lakshmi Gas");
  });

  test("an invalid value names its field", async () => {
    expect(
      await saveRequirementsAction(
        agentId,
        form({ business_name: "Changed", max_call_minutes: "ten" }),
      ),
    ).toEqual({ error: "Check “Longest call (minutes)”." });
    expect(
      await saveRequirementsAction(
        agentId,
        form({ primary_language: "fr-FR" }),
      ),
    ).toEqual({ error: "Check “Main language”." });
    expect((await stored()).business_name).toBe("Lakshmi Gas");
  });

  test("another workspace's agent can't be changed", async () => {
    const [other] = await db
      .insert(users)
      .values({ name: "Other", email: `${crypto.randomUUID()}@example.com` })
      .returning({ id: users.id });
    vi.mocked(requireOrg).mockResolvedValue({
      userId: other!.id,
      ...(await startingOrganization(other!.id)),
    });
    expect(
      await saveRequirementsAction(agentId, form({ business_name: "Mine" })),
    ).toEqual({ error: "This agent doesn't exist." });
    expect((await stored()).business_name).toBe("Lakshmi Gas");
  });
});
