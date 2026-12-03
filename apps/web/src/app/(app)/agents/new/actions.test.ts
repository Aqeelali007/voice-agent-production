import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { eq, sql } from "drizzle-orm";
import { after } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  createAgentAction,
  type CreationReply,
  creationStateAction,
  generateAgentAction,
  savePromptAction,
  saveProgressAction,
} from "@/app/(app)/agents/new/actions";
import { db } from "@/db";
import {
  agents,
  agentVersions,
  auditLogs,
  builderSessions,
  creationSessions,
  documents,
  knowledgeFacts,
  members,
  organizations,
  rateLimits,
  users,
} from "@/db/schema";
import { archiveAgent, getAgent, listAgents } from "@/server/agents/agents";
import { bakeryResponse } from "@/server/builder/bakery-response";
import { questionsFor } from "@/server/builder/build-agent";
import { answer as answerBuilder, getBuilder } from "@/server/builder/builder";
import {
  builderConfigured,
  BuilderError,
  design,
  discover,
  generateAgent,
} from "@/server/builder/model";
import { stillNeeded } from "@/server/builder/requirements";
import type { Answers, GeneratedAgent } from "@/server/builder/schemas";
import { type CreationState, STALE_MS } from "@/server/creation/creation";
import { startingOrganization } from "@/server/organizations";
import { LIMITS } from "@/server/rate-limit";
import { sessionSpec } from "@/server/runtime/runtime";
import { type OrgScope, requireOrg, withOrg } from "@/server/tenancy";

// Making a new agent, from the page's actions to the test database. The signed-in member and the model are
// simulated. What after() is given waits until a test runs it, as it would once the action has returned.
// PGlite has one connection, so it runs "at once" transactions one after another, in either order. What keeps
// them apart on a real server is in creation.ts: the row lock, or the advisory lock and the primary key
// before there's a row.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
  after: vi.fn(),
}));
vi.mock("@/server/tenancy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/tenancy")>()),
  requireOrg: vi.fn(),
}));
vi.mock("@/server/builder/model", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/builder/model")>()),
  builderConfigured: vi.fn(),
  generateAgent: vi.fn(),
  discover: vi.fn(),
  design: vi.fn(),
}));

type Stage = CreationState["stage"];
type At<S extends Stage> = Extract<CreationState, { stage: S }>;

const INPUTS = {
  type: null,
  description: "We're a bakery in [your city]. Take cake orders in Telugu.",
  language: null,
};
const given = (options: string[], text = ""): Answers[string] => ({
  skipped: false,
  options,
  text,
});
const SKIPPED: Answers[string] = { skipped: true, options: [], text: "" };
const ANSWERS: Answers = {
  fulfilment: given(["Home delivery"]),
  custom_cakes: given(["Yes"], "Photo cakes need 2 days"),
  payment: SKIPPED,
  refunds: given([], "Ask the owner"),
  who_handles: given(["Yes, note them down"]),
};

let scope: OrgScope;
let sessionId: string;
let runs: (() => Promise<void>)[];

async function newMember(organizationId?: string): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  const userId = user!.id;
  if (!organizationId)
    return { userId, ...(await startingOrganization(userId)) };
  const member = { organizationId, userId, role: "member" };
  await db.insert(members).values({ ...member, createdAt: new Date() });
  return member;
}
const signIn = (as: OrgScope) => vi.mocked(requireOrg).mockResolvedValue(as);

/** Runs what after() was given. */
const finishRuns = () => Promise.all(runs.splice(0).map((run) => run()));
const load = () => creationStateAction(sessionId);
const revisionOf = (state: CreationState) =>
  "revision" in state ? state.revision : 0;

/** The state, once it's checked to be at that stage. */
function at<S extends Stage>(state: CreationState | undefined, stage: S) {
  expect(state?.stage).toBe(stage);
  return state as At<S>;
}

/** Each of these does what an up-to-date page would; `revision` makes it an older one. */
async function generate(
  over: Partial<Parameters<typeof generateAgentAction>[0]> = {},
) {
  const revision = revisionOf(await load());
  return generateAgentAction({ sessionId, revision, ...INPUTS, ...over });
}
async function go(position: number, answers?: Answers, revision?: number) {
  revision ??= revisionOf(await load());
  return saveProgressAction({ sessionId, revision, position, answers });
}
async function writePrompt(prompt: string | null, revision?: number) {
  revision ??= revisionOf(await load());
  return savePromptAction({ sessionId, revision, prompt });
}
async function create(revision?: number) {
  revision ??= revisionOf(await load());
  return createAgentAction({ sessionId, revision });
}

async function toQuestions(response = bakeryResponse()) {
  vi.mocked(generateAgent).mockResolvedValueOnce(response);
  await generate();
  await finishRuns();
}
async function toReview(response = bakeryResponse()) {
  await toQuestions(response);
  const questions = questionsFor(response);
  const answers = Object.fromEntries(
    questions.map((q) => [q.id, ANSWERS[q.id]!]),
  );
  if (questions.length > 0) await go(questions.length + 1, answers);
  return at(await load(), "review");
}
const agentIdOf = ({ state }: CreationReply) => at(state, "created").agentId;

const row = async (as = scope) =>
  (
    await withOrg(as.organizationId, (tx) =>
      tx
        .select()
        .from(creationSessions)
        .where(eq(creationSessions.id, sessionId)),
    )
  )[0];
/** Uses of the generation limit. */
const uses = async () =>
  (
    await db
      .select({ hits: rateLimits.hits })
      .from(rateLimits)
      .where(eq(rateLimits.key, `builder.generate:${scope.userId}`))
  )[0]?.hits ?? 0;

/** Runs these as the tables' owner, then goes back to the app's role. */
async function asOwner(...statements: string[]) {
  for (const s of ["reset role", ...statements, "set role app"])
    await db.execute(sql.raw(s));
}

/** Makes the database itself refuse a write while `work` runs. */
async function refusing(write: string, work: () => Promise<unknown>) {
  await asOwner(
    "create or replace function refuse() returns trigger language plpgsql as $$ begin raise exception 'simulated failure'; end $$",
    `create trigger refuse before ${write} execute function refuse()`,
  );
  try {
    await work();
  } finally {
    const table = / on (\w+)/.exec(write)![1];
    await asOwner(`drop trigger refuse on ${table}`);
  }
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  runs = [];
  vi.mocked(after).mockImplementation((run) => {
    runs.push(run as () => Promise<void>);
  });
  vi.mocked(builderConfigured).mockReturnValue(true);
  vi.mocked(generateAgent).mockImplementation(async () => bakeryResponse());
  scope = await newMember();
  signIn(scope);
  sessionId = randomUUID();
});
afterEach(() => {
  vi.useRealTimers();
  expect(discover).not.toHaveBeenCalled();
  expect(design).not.toHaveBeenCalled();
});

describe("who can use a session", () => {
  test("migrations are in order, so an existing database gets the new ones too", () => {
    const { entries } = JSON.parse(
      readFileSync("drizzle/meta/_journal.json", "utf8"),
    ) as { entries: { idx: number; when: number; tag: string }[] };
    expect(entries.map((e) => e.idx)).toEqual(entries.map((_, i) => i));
    expect(entries.map((e) => e.when)).toEqual(
      entries.map((e) => e.when).sort((a, b) => a - b),
    );
    expect(entries.map((e) => e.tag)).toContain("0031_creation_sessions");
  });

  test("the table's row-level security is enabled, forced and by workspace", async () => {
    await generate();
    const { rows } = await db.execute(sql`
      select relrowsecurity as enabled, relforcerowsecurity as forced
      from pg_class where relname = 'creation_sessions'`);
    expect(rows).toEqual([{ enabled: true, forced: true }]);

    const other = await newMember();
    expect(await row(other)).toBeUndefined();
    expect(await db.select().from(creationSessions)).toEqual([]); // no workspace, no rows
    await expect(
      withOrg(other.organizationId, (tx) =>
        tx.insert(creationSessions).values({
          organizationId: scope.organizationId,
          createdBy: other.userId,
          id: randomUUID(),
          status: "generating",
          description: "Someone else's",
          runId: randomUUID(),
          runStartedAt: new Date(),
        }),
      ),
    ).rejects.toThrow();
  });

  test.each([
    ["another workspace", () => newMember()],
    ["another member", () => newMember(scope.organizationId)],
  ])(
    "%s can't read it, change it, or tell that it exists",
    async (_, newOther) => {
      await toReview();
      const before = await row();
      const { revision } = before!;
      signIn(await newOther());

      /** Every request, with the real session's id or one nobody has used. */
      const tryAll = async (id: string) => {
        const seen = { sessionId: id, revision };
        return [
          await creationStateAction(id),
          await generateAgentAction({ ...seen, ...INPUTS }),
          await saveProgressAction({ ...seen, position: 0 }),
          await savePromptAction({ ...seen, prompt: "Mine now" }),
          await createAgentAction(seen),
          // Their own new session, under the same id.
          await generateAgentAction({ ...seen, revision: 0, ...INPUTS }),
        ];
      };
      const replies = await tryAll(sessionId);

      expect(replies).toEqual(await tryAll(randomUUID()));
      expect(replies[0]).toEqual({ stage: "not_found" });
      for (const reply of replies.slice(1, 5) as CreationReply[])
        expect(reply).toMatchObject({
          state: { stage: "not_found" },
          error: expect.any(String),
        });

      await finishRuns();
      signIn(scope);
      expect(
        await withOrg(scope.organizationId, (tx) =>
          tx
            .select()
            .from(creationSessions)
            .where(eq(creationSessions.createdBy, scope.userId)),
        ),
      ).toEqual([before]);
    },
  );

  test("invalid input is refused before anything is read or saved", async () => {
    const seen = { sessionId, revision: 0 };
    const bad = [
      generateAgentAction({ ...seen, ...INPUTS, description: "  Too short " }),
      generateAgentAction({
        ...seen,
        ...INPUTS,
        description: "x".repeat(2001),
      }),
      generateAgentAction({ ...seen, ...INPUTS, language: "ta-IN" as "te-IN" }),
      generateAgentAction({ ...seen, ...INPUTS, type: "hacker" as "sales" }),
      generateAgentAction({ ...seen, ...INPUTS, revision: -1 }),
      generateAgentAction({ ...seen, ...INPUTS, sessionId: "1" }),
      generateAgentAction({
        ...seen,
        ...INPUTS,
        status: "ready",
      } as unknown as Parameters<typeof generateAgentAction>[0]),
      saveProgressAction({ ...seen, position: -1 }),
      saveProgressAction({ ...seen, position: 1.5 }),
      saveProgressAction({
        ...seen,
        position: 1,
        answers: { refunds: given([], "x".repeat(1001)) },
      }),
      createAgentAction(null as never),
    ];
    for (const reply of await Promise.all(bad))
      expect(reply).toEqual({ error: expect.any(String) });
    expect(await creationStateAction("1")).toEqual({ stage: "not_found" });
    expect(await row()).toBeUndefined();
    expect(after).not.toHaveBeenCalled();

    const allowed = { ...INPUTS, description: ` ${"x".repeat(2000)} ` };
    at((await generate(allowed)).state, "generating");
  });

  test("deleting the workspace deletes it", async () => {
    await generate();
    await db
      .delete(organizations)
      .where(eq(organizations.id, scope.organizationId));
    expect(await row()).toBeUndefined();
  });
});

describe("one AI call for each run", () => {
  test("the run is saved and the action returns before the call, which gets the owner's own words", async () => {
    await withOrg(scope.organizationId, async (tx) => {
      const [document] = await tx
        .insert(documents)
        .values({
          organizationId: scope.organizationId,
          fileName: "prices.txt",
          mediaType: "text/plain",
          sizeBytes: 10,
          sha256: randomUUID(),
          storageKey: `documents/x/${randomUUID()}`,
          status: "ready",
        })
        .returning();
      await tx.insert(knowledgeFacts).values({
        organizationId: scope.organizationId,
        documentId: document!.id,
        kind: "price",
        subject: "Cake",
        value: "Rs 500",
        quote: "Cake: Rs 500",
      });
    });

    const { state } = await generate({
      type: "order_management",
      language: "te-IN",
    });

    at(state, "generating");
    expect(await row()).toMatchObject({
      status: "generating",
      type: "order_management",
      description: INPUTS.description,
      language: "te-IN",
    });
    expect(generateAgent).not.toHaveBeenCalled();
    await finishRuns();
    expect(vi.mocked(generateAgent).mock.calls).toEqual([
      [
        `I want a order management agent. ${INPUTS.description}`,
        "te-IN",
        [
          {
            kind: "price",
            subject: "Cake",
            value: "Rs 500",
            documentName: "prices.txt",
          },
        ],
      ],
    ]);
  });

  test("double clicks, refreshes and other tabs join the run, even with other inputs", async () => {
    const click = { sessionId, revision: 0, ...INPUTS };
    const replies = await Promise.all([
      generateAgentAction(click),
      generateAgentAction(click),
    ]);
    replies.push(
      await generate({ description: "Something else entirely" }), // a tab that's up to date
      await generateAgentAction(click),
    );

    // Each says which inputs the run is using, so a tab whose own weren't used can keep them.
    for (const reply of replies)
      expect(reply).toEqual({
        state: { stage: "generating", revision: 1, inputs: INPUTS },
      });
    at(await load(), "generating");
    expect(runs).toHaveLength(1);
    expect(await uses()).toBe(1);

    await finishRuns();
    expect(generateAgent).toHaveBeenCalledTimes(1);
    expect((await row())?.description).toBe(INPUTS.description);
  });

  test("with the same inputs, the result is used again, and answers and Back never call the AI", async () => {
    await toQuestions();
    await go(2, { fulfilment: given(["Home delivery"]) });
    at((await go(0)).state, "prompt");
    at((await go(1)).state, "prompt"); // leaving the first step is Generate's job

    // Only a page that's up to date goes back to the first question.
    const again = await generate({ description: ` ${INPUTS.description}\n` });

    expect(at(again.state, "questions")).toMatchObject({
      position: 1,
      answers: { fulfilment: given(["Home delivery"]) },
    });
    await go(2);
    const old = await generate({ revision: 1 });
    expect(old.error).toBeUndefined();
    expect(at(old.state, "questions").position).toBe(2);
    expect(generateAgent).toHaveBeenCalledTimes(1);
    expect(await uses()).toBe(1);
  });

  test("with no questions, the same inputs go back to the review", async () => {
    await toReview({ ...bakeryResponse(), questions: [] });
    await writePrompt("My own words");
    at((await go(0)).state, "prompt");

    expect(at((await generate()).state, "review").prompt).toBe("My own words");
    expect(runs).toEqual([]);
  });

  test.each([
    ["description", { description: "We're a clinic. Book appointments." }],
    ["type", { type: "sales" as const }],
    ["language", { language: "hi-IN" as const }],
  ])(
    "a changed %s starts one new run and clears what the old one made",
    async (_, change) => {
      await toReview();
      await writePrompt("My own words");
      const revision = revisionOf(await load());
      const click = { sessionId, revision, ...INPUTS, ...change };

      const replies = await Promise.all([
        generateAgentAction(click),
        generateAgentAction(click),
      ]);

      for (const { state } of replies) at(state, "generating");
      expect(runs).toHaveLength(1);
      expect(await row()).toMatchObject({
        ...INPUTS,
        ...change,
        response: null,
        answers: {},
        position: 0,
        promptEdit: null,
        promptBase: null,
      });

      await finishRuns();
      expect(at(await load(), "questions")).toMatchObject({
        position: 1,
        answers: {},
      });
      // The same click again, and the first one, which has other inputs now.
      const before = await row();
      const replayed = await generateAgentAction(click);
      expect(at(replayed.state, "questions").revision).toBe(before!.revision);
      const first = await generate({ revision: 0 });
      expect(first).toMatchObject({ outdated: true });
      at(first.state, "questions");
      expect(await row()).toEqual(before);
      expect(generateAgent).toHaveBeenCalledTimes(2);
      expect(await uses()).toBe(2);
    },
  );

  test("after a failure only Try again starts a run; requests from before it never do", async () => {
    vi.mocked(generateAgent).mockRejectedValueOnce(
      new BuilderError("The builder is busy right now."),
    );
    await generate();
    const during = revisionOf(await load());
    await finishRuns();
    expect(at(await load(), "prompt")).toEqual({
      stage: "prompt",
      revision: during + 1,
      inputs: INPUTS,
      error: "The builder is busy right now.",
    });
    expect(console.error).not.toHaveBeenCalled();

    const before = await row();
    for (const revision of [0, during]) {
      const late = await generate({ revision });
      expect(late).toMatchObject({ outdated: true });
      at(late.state, "prompt");
    }
    expect(await row()).toEqual(before);
    expect(runs).toEqual([]);

    // Try again, clicked twice
    const click = { sessionId, revision: during + 1, ...INPUTS };
    await Promise.all([generateAgentAction(click), generateAgentAction(click)]);
    expect(runs).toHaveLength(1);
    vi.mocked(generateAgent).mockRejectedValueOnce(new BuilderError("Again."));
    await finishRuns();
    expect((await generateAgentAction(click)).outdated).toBe(true); // replayed
    expect(runs).toEqual([]);
    expect(generateAgent).toHaveBeenCalledTimes(2);

    await generate();
    await finishRuns();
    at(await load(), "questions");
    expect(generateAgent).toHaveBeenCalledTimes(3);
  });

  test("a crashed run fails once it's stale, and its late result or failure changes nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const waiting: {
      resolve: (response: GeneratedAgent) => void;
      reject: (error: Error) => void;
    }[] = [];
    vi.mocked(generateAgent).mockImplementation(
      () => new Promise((resolve, reject) => waiting.push({ resolve, reject })),
    );
    const start = async () => {
      const { state } = await generate();
      const revision = at(state, "generating").revision;
      const done = finishRuns();
      await vi.waitFor(() => expect(generateAgent).toHaveBeenCalled());
      vi.mocked(generateAgent).mockClear();
      return { revision, done };
    };
    const first = await start();

    vi.setSystemTime(Date.now() + STALE_MS - 1000);
    at(await load(), "generating");
    vi.setSystemTime(Date.now() + 2000);
    // The first request to find it stale was made before it failed, so it isn't Try again.
    const late = await generateAgentAction({
      sessionId,
      revision: first.revision,
      ...INPUTS,
    });
    expect(late.outdated).toBe(true);
    expect(at(late.state, "prompt").error).toMatch(/try again/i);
    expect(generateAgent).not.toHaveBeenCalled();

    const failed = await row();
    waiting[0]!.resolve(bakeryResponse());
    await first.done;
    expect(await row()).toEqual(failed);

    const second = await start();
    vi.setSystemTime(Date.now() + STALE_MS + 1000);
    expect((await load()).stage).toBe("prompt");
    const third = await start();
    const running = await row();
    waiting[1]!.reject(new BuilderError("Late."));
    await second.done;
    expect(await row()).toEqual(running);

    waiting[2]!.resolve({ ...bakeryResponse(), questions: [] });
    await third.done;
    at(await load(), "review");
  });

  test("an unexpected failure ends the run with a safe message, and the log leaves out what was sent", async () => {
    vi.mocked(generateAgent).mockRejectedValueOnce(
      new TypeError(`can't read ${INPUTS.description}`),
    );
    await generate();
    await finishRuns();

    expect(at(await load(), "prompt").error).toBe(
      "The builder ran into a problem. Please try again.",
    );
    const log = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(log).toContain("TypeError");
    expect(log).toContain("actions.test.ts");
    expect(log).not.toContain("bakery");
  });

  test("when loading the facts fails, the run ends without a call", async () => {
    await generate();
    await asOwner("revoke select on knowledge_facts from app");
    await finishRuns();
    await asOwner("grant select on knowledge_facts to app");

    expect(generateAgent).not.toHaveBeenCalled();
    expect(at(await load(), "prompt").error).toMatch(/try again/i);
  });

  test("a result that can't be saved fails the run; if that can't be saved either, it goes stale", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await generate();
    await refusing(
      "update on creation_sessions for each row when (new.status = 'ready')",
      finishRuns,
    );
    expect(at(await load(), "prompt").error).toMatch(/try again/i);

    await generate();
    await refusing("update on creation_sessions for each row", finishRuns);
    at(await load(), "generating");
    vi.setSystemTime(Date.now() + STALE_MS + 1000);
    at(await load(), "prompt");
    expect(generateAgent).toHaveBeenCalledTimes(2);
    expect(runs).toEqual([]);

    const log = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(log).toContain("P0001"); // Postgres's code for the failure
    expect(log).not.toContain("Sweet Bakes"); // the response
    expect(log).not.toContain("[your city]"); // the description
  });

  test("the limit counts only new runs, and a refused run changes nothing", async () => {
    await toReview();
    await writePrompt("My own words");
    const [most] = LIMITS["builder.generate"];
    await db
      .update(rateLimits)
      .set({ hits: most })
      .where(eq(rateLimits.key, `builder.generate:${scope.userId}`));
    const before = await row();

    const refused = await generate({ description: "We're a clinic now." });

    expect(refused.error).toMatch(/Try again in \d+ minute/);
    expect(at(refused.state, "review").prompt).toBe("My own words");
    expect(await row()).toEqual(before);
    expect(runs).toEqual([]);

    // Its own result still opens.
    expect((await generate()).error).toBeUndefined();
    sessionId = randomUUID();
    expect(await generate()).toMatchObject({
      state: { stage: "not_found" },
      error: expect.stringMatching(/Try again in/),
    });
    expect(await row()).toBeUndefined();
  });

  test("without an AI key it shows the usual error, with nothing started, cleared or counted", async () => {
    await toReview();
    const before = await row();
    vi.mocked(builderConfigured).mockReturnValue(false);

    const { state, error } = await generate({ language: "hi-IN" });

    expect(error).toContain("The builder isn't set up");
    expect(readFileSync("src/server/builder/model.ts", "utf8")).toContain(
      error, // the same words
    );
    at(state, "review");
    expect(await row()).toEqual(before);
    expect(await uses()).toBe(1);
    expect(runs).toEqual([]);
  });
});

/** Every text value, however deep. */
const texts = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : value && typeof value === "object"
      ? Object.values(value).flatMap(texts)
      : [];

/** Everything the response says that isn't in its questions, which are all the browser may see. */
function hiddenText(response: GeneratedAgent) {
  const shown = JSON.stringify(questionsFor(response));
  return texts(response)
    .filter((text) => text && !shown.includes(text))
    .map((text) => (text.length > 12 ? text : JSON.stringify(text))); // a short one only as a whole value
}
const HIDDEN_NAMES =
  /"(rule|turns_off|skip_turns_off|detail|response|spec|workflow|nodes|edges|prompt|aiPrompt|promptEdit|promptBase|unanswered|problems|run|runId)":/;

describe("what the browser gets", () => {
  test("before the review, no state or reply has anything hidden, and reloading shows the same", async () => {
    const response = bakeryResponse();
    const hidden = hiddenText(response);
    expect(hidden).toEqual(
      expect.arrayContaining([
        "The shop makes custom cakes.", // an option's rule
        '"sorry_area"', // a step an option turns off
        response.role,
        response.steps[0]!.say,
      ]),
    );
    const seen: unknown[] = [];
    const see = async (reply: CreationReply, stage: Stage) => {
      at(reply.state, stage);
      expect(await load()).toEqual(reply.state);
      seen.push(reply);
    };

    seen.push(await load());
    await see(await generate(), "generating");
    await see(await go(1), "generating");
    vi.mocked(generateAgent).mockResolvedValueOnce(response);
    await finishRuns();
    await see(await generate({ revision: 1 }), "questions");
    expect(at(await load(), "questions")).toEqual({
      stage: "questions",
      revision: 2,
      position: 1,
      questions: questionsFor(response),
      answers: {},
    });
    await see(await go(6), "questions"); // a forged position
    await see(await writePrompt("Forged"), "questions");
    await see(await create(), "questions");
    const firstFour = Object.entries(ANSWERS).slice(0, 4);
    for (const [i, [id, answer]] of firstFour.entries())
      await see(await go(i + 2, { [id]: answer }), "questions");
    await see(await go(6), "questions"); // the last question is still open
    await see(await go(1, undefined, 1), "questions"); // out of date

    // Going back from the review hides it again, including the edit.
    await go(6, { who_handles: SKIPPED });
    at(await load(), "review");
    const edit = at((await writePrompt("SECRET EDIT")).state, "review");
    for (const part of ["SECRET EDIT", "sorry_area", response.role])
      expect(JSON.stringify(edit)).toContain(part); // so the check below means something
    await see(await go(5), "questions");
    await see(await go(0), "prompt");

    const values = JSON.stringify(texts(seen));
    for (const part of [...hidden, "SECRET EDIT"])
      expect(values).not.toContain(part);
    expect(JSON.stringify(seen)).not.toMatch(HIDDEN_NAMES);
    expect(JSON.stringify(edit)).toMatch(HIDDEN_NAMES);
  });

  test("while it's generating, only the run's own inputs are there, even when it replaces a result", async () => {
    await toReview();
    at((await writePrompt("SECRET EDIT")).state, "review");
    await go(0);
    const inputs = {
      type: "sales" as const,
      description: "We're a florist in Pune.",
      language: "hi-IN" as const,
    };
    const { revision } = (await row())!;
    const { state } = await generate(inputs);
    const expected = { stage: "generating", revision: revision + 1, inputs };
    expect(state).toEqual(expected);
    expect(await load()).toEqual(expected);
    // Another tab's request joins it, and is told its inputs rather than its own.
    expect(
      (await generate({ ...INPUTS, description: "Something else entirely" }))
        .state,
    ).toEqual(expected);

    const other = await newMember(scope.organizationId);
    signIn(other);
    expect(await load()).toEqual({ stage: "not_found" });
    signIn(scope);
  });

  test("a position saved past an open question is never trusted", async () => {
    await toQuestions();
    for (const answers of [{}, { ...ANSWERS, who_handles: given([], " ") }]) {
      await withOrg(scope.organizationId, (tx) =>
        tx.update(creationSessions).set({ position: 6, answers }),
      );
      const { position } = at(await load(), "questions");
      expect(position).toBe(Object.keys(answers).length || 1);
      at((await create()).state, "questions");
      expect(await listAgents(scope)).toEqual([]);
    }
  });

  test("with no questions it goes straight to the review, and back to the description", async () => {
    const review = await toReview({ ...bakeryResponse(), questions: [] });
    expect(review).toMatchObject({ position: 1, unanswered: [] });
    expect(at((await go(0)).state, "prompt")).toMatchObject({
      inputs: INPUTS,
      error: null,
    });
  });

  test("the review has the agent, its prompt, what's unanswered and the problems", async () => {
    const response = bakeryResponse();
    response.steps = response.steps.filter((s) => s.type !== "greeting");
    response.steps[0]!.exits[0]!.condition = "";
    const review = await toReview(response);

    expect(review).toMatchObject({
      position: 6,
      edited: false,
      answersChanged: false,
      unanswered: ["payment methods"],
    });
    expect(review.prompt).toBe(review.aiPrompt);
    expect(review.prompt).toContain("Photo cakes need 2 days");
    expect(review.spec).not.toHaveProperty("prompt");
    expect(review.spec.agent.name).toBe("Sweet Bakes orders");
    expect(review.problems.map((p) => p.code)).toContain("no_greeting");
    expect(review.problems.length).toBeGreaterThan(1);
    expect(await load()).toEqual(review);
  });
});

describe("saving answers and where the owner is", () => {
  test("answers, skips and the position survive a reload, and can be changed", async () => {
    await toQuestions();
    await go(2, { fulfilment: given(["Home delivery", "Home delivery"]) });
    await go(3, { custom_cakes: given([], "  కస్టమ్ cakes\n2 days  ") });
    await go(4, { payment: { ...SKIPPED, text: "left over" } });

    expect(at(await load(), "questions")).toMatchObject({
      position: 4,
      answers: {
        fulfilment: given(["Home delivery"]),
        custom_cakes: given([], "కస్టమ్ cakes\n2 days"),
        payment: SKIPPED,
      },
    });

    await go(1);
    await go(2, { fulfilment: given(["Home delivery", "Store pickup"]) });
    expect(at(await load(), "questions")).toMatchObject({
      position: 2,
      answers: { fulfilment: given(["Home delivery", "Store pickup"]) },
    });

    // An empty answer takes back the saved one, so the owner can't go past that question.
    expect((await go(3, { custom_cakes: given([], "  ") })).error).toMatch(
      /Answer or skip/,
    );
    const back = await go(1, { custom_cakes: given([], "  ") });
    expect(at(back.state, "questions").answers).not.toHaveProperty(
      "custom_cakes",
    );
    expect((await go(3)).error).toMatch(/Answer or skip/);
    expect((await go(2)).error).toBeUndefined();
  });

  test("an out-of-date save changes nothing and returns the latest", async () => {
    await toQuestions();
    const revision = revisionOf(await load());
    const save = (option: string) =>
      go(2, { fulfilment: given([option]) }, revision);

    const replies = await Promise.all([
      save("Home delivery"),
      save("Store pickup"),
    ]);

    const [kept, refused] = replies[0]!.error ? replies.reverse() : replies;
    expect(kept!.error).toBeUndefined();
    expect(refused).toEqual({
      state: kept!.state,
      error: expect.stringContaining("out of date"),
      outdated: true,
    });
    expect(await load()).toEqual(kept!.state);

    await go(6, ANSWERS);
    const before = await row();
    expect(await writePrompt("Old tab", revision)).toMatchObject({
      outdated: true,
      state: { stage: "review" },
    });
    expect(await create(revision)).toMatchObject({
      outdated: true,
      state: { stage: "review" },
    });
    expect(await row()).toEqual(before);
  });

  test("a save from before a new run is refused, even for a question with the same id", async () => {
    await toQuestions();
    const revision = revisionOf(await load());
    await generate({ language: "hi-IN" });
    await finishRuns();

    const old = await go(2, { fulfilment: given(["Home delivery"]) }, revision);

    expect(old.outdated).toBe(true);
    expect((await row())?.answers).toEqual({});
  });

  test("unknown questions and options, and two options for a single choice, are refused", async () => {
    await toQuestions();
    const before = await row();
    const bad: Answers[] = [
      { nothing: given([], "Hi") },
      { constructor: given([], "Hi") },
      { fulfilment: given(["By drone"]) },
      { fulfilment: given(["home delivery"]) },
      { custom_cakes: given(["Yes", "No"]) },
      { fulfilment: given(["Home delivery"]), payment: given(["Gold"]) },
    ];
    for (const answers of bad)
      expect((await go(1, answers)).error).toBe(
        "That isn't an answer to this question.",
      );
    expect((await go(99, ANSWERS)).error).toMatch(/Answer or skip/);
    expect(await row()).toEqual(before);
  });

  test("saves for another step are refused", async () => {
    const wrong = "That can't be changed at this step.";
    await generate();
    expect((await go(1, ANSWERS)).error).toBe(wrong);
    expect((await writePrompt("Too early")).error).toBe(wrong);
    expect((await create()).error).toBe(wrong);
    vi.mocked(generateAgent).mockResolvedValueOnce(bakeryResponse());
    await finishRuns();
    expect((await writePrompt("Too early")).error).toBe(wrong);
    await go(6, ANSWERS);
    const before = await row();
    expect((await go(6, { payment: given(["Cash"]) })).error).toBe(wrong);
    expect(await row()).toEqual(before);
  });

  test("a question whose id every object has still needs its own answer", async () => {
    const response = bakeryResponse();
    response.questions = [
      { ...response.questions[0]!, id: "constructor" },
      response.questions[1]!,
    ];
    await toQuestions(response);

    expect((await go(2)).error).toMatch(/Answer or skip/);
    await go(2, { constructor: given(["Home delivery"]) });
    expect(at(await load(), "questions").position).toBe(2);
  });
});

describe("editing the prompt", () => {
  const TYPED =
    "## Role\nమీరు Sweet Bakes కి సమాధానం ఇస్తారు.\n\n## नियम\n- कीमत मत बताओ।\r\n\t- **Never** guess  ✓\n\n\n## Now\nEnd";

  test("it's kept word for word, without the spaces around it", async () => {
    await toReview();
    expect(
      at((await writePrompt(`\n ${TYPED} \n`)).state, "review"),
    ).toMatchObject({ prompt: TYPED, edited: true, answersChanged: false });
    expect(at(await load(), "review").prompt).toBe(TYPED);
  });

  test("blank text and 12,001 characters are refused, and 12,000 is saved", async () => {
    await toReview();
    const before = await row();
    expect(await writePrompt(" \n\t ")).toEqual({
      error: "The prompt can't be empty.",
    });
    expect(await writePrompt("x".repeat(12_001))).toEqual({
      error: "Keep the prompt to 12,000 characters or fewer.",
    });
    expect(await row()).toEqual(before);

    const longest = "అ".repeat(12_000);
    const { state } = await writePrompt(` ${longest} `);
    expect(at(state, "review").prompt).toBe(longest);
  });

  test("a changed answer keeps the edit, updates the AI's version and says so until it matches or is restored", async () => {
    const before = await toReview();
    await writePrompt(TYPED);
    await go(5);
    const changed = await go(6, { who_handles: given([], "Priya does") });

    const review = at(changed.state, "review");
    expect(review).toMatchObject({
      prompt: TYPED,
      edited: true,
      answersChanged: true,
    });
    expect(review.aiPrompt).toContain("Priya does");
    expect(review.aiPrompt).not.toBe(before.aiPrompt);

    // Saving the edit again doesn't clear it, but going back to the old answer does.
    const again = await writePrompt(`${TYPED} more`);
    expect(at(again.state, "review").answersChanged).toBe(true);
    await go(5);
    await go(6, { who_handles: ANSWERS.who_handles! });
    expect(at(await load(), "review")).toMatchObject({
      prompt: `${TYPED} more`,
      answersChanged: false,
    });

    await go(5);
    await go(6, { who_handles: given([], "Ravi does") });
    const restored = at((await writePrompt(null)).state, "review");
    expect(restored).toMatchObject({ edited: false, answersChanged: false });
    expect(restored.prompt).toBe(restored.aiPrompt);
    expect(restored.prompt).toContain("Ravi does");
    expect(generateAgent).toHaveBeenCalledTimes(1);
  });

  test("saving the AI's own version isn't an edit, so it follows the answers", async () => {
    const { aiPrompt } = await toReview();
    await writePrompt(TYPED);
    const same = at((await writePrompt(aiPrompt)).state, "review");
    expect(same).toMatchObject({ edited: false, answersChanged: false });
    await go(5);
    await go(6, { who_handles: given([], "Priya does") });
    expect(at(await load(), "review").prompt).toContain("Priya does");
  });
});

describe("Create Agent", () => {
  const version1 = (agentId: string) =>
    withOrg(scope.organizationId, (tx) =>
      tx.select().from(agentVersions).where(eq(agentVersions.agentId, agentId)),
    );
  /** How many of everything Create Agent adds. */
  const counts = () =>
    withOrg(scope.organizationId, async (tx) => ({
      agents: await tx.$count(agents),
      versions: await tx.$count(agentVersions),
      builders: await tx.$count(builderSessions),
      audits: await tx.$count(auditLogs),
    }));

  test("version 1 has the exact edited prompt, as the runtime reads it, and nothing is approved", async () => {
    const [ready] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(documents)
        .values(
          (["ready", "processing"] as const).map((status) => ({
            organizationId: scope.organizationId,
            fileName: `${status}.txt`,
            mediaType: "text/plain",
            sizeBytes: 10,
            sha256: randomUUID(),
            storageKey: `documents/x/${randomUUID()}`,
            status,
          })),
        )
        .returning(),
    );
    await toReview();
    const prompt =
      "## Role\nమీరు Sweet Bakes.\n\n\n## नियम\n- **Never** guess ✓";
    await writePrompt(prompt);

    const agentId = agentIdOf(await create());

    const found = await getAgent(scope, agentId);
    expect(found?.agent).toMatchObject({
      name: "Sweet Bakes orders",
      type: "order_management",
      description: "Take orders and answer questions.",
      status: "READY_FOR_REVIEW",
      deployedVersionId: null,
      createdBy: scope.userId,
    });
    const versions = await version1(agentId);
    expect(versions).toMatchObject([
      { number: 1, state: "draft", approvedBy: null, approvedAt: null },
    ]);
    expect(versions[0]!.spec).toMatchObject({
      prompt,
      guardrails: [],
      escalation_rules: [],
      knowledge_sources: [{ document_id: ready!.id }],
    });
    const session = await sessionSpec({
      sid: randomUUID(),
      org: scope.organizationId,
      user: scope.userId,
      agent: agentId,
      version: versions[0]!.id,
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    expect(session?.spec.prompt).toBe(prompt);
    const log = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs),
    );
    expect(log).toMatchObject([
      { action: "agent.created", targetId: agentId, actorId: scope.userId },
    ]);
  });

  test("without an edit it saves the AI's version; a flow with problems is CONFIGURING", async () => {
    const response = bakeryResponse();
    response.steps.find((s) => s.id === "need")!.exits[0]!.condition = "";
    const { prompt, problems } = await toReview(response);
    expect(problems).not.toEqual([]);

    const agentId = agentIdOf(await create());

    const found = await getAgent(scope, agentId);
    expect(found?.spec?.prompt).toBe(prompt);
    expect(found?.agent.status).toBe("CONFIGURING");
  });

  test("clicked twice, or again later, it opens the same agent; nothing can change after that", async () => {
    await toReview();
    const revision = revisionOf(await load());
    const ids = (await Promise.all([create(revision), create(revision)])).map(
      agentIdOf,
    );
    ids.push(agentIdOf(await create(revision)), agentIdOf(await create(99)));
    expect(new Set(ids).size).toBe(1);
    const before = await row();
    expect(await counts()).toMatchObject({ agents: 1, versions: 1 });

    const state = { stage: "created", agentId: ids[0] };
    for (const now of [revision, before!.revision])
      for (const reply of [
        await go(1, ANSWERS, now),
        await writePrompt("Too late", now),
        await generate({ revision: now }),
        await generate({ revision: now, language: "hi-IN" }),
      ])
        expect(reply).toEqual({
          state,
          error: "This agent has already been created.",
        });
    expect(await load()).toEqual(state);

    // Deleting archives the agent. Even if its row were gone, there'd never be a second agent.
    await archiveAgent(scope, ids[0]!);
    expect(await create()).toEqual({ state });
    await withOrg(scope.organizationId, (tx) =>
      tx.delete(agents).where(eq(agents.id, ids[0]!)),
    );
    expect(await create()).toEqual({ state });
    expect(await counts()).toMatchObject({ agents: 0, versions: 0 });
    expect(await row()).toEqual(before);
    expect(generateAgent).toHaveBeenCalledTimes(1);
  });

  test.each([
    "insert on builder_sessions for each row",
    "update on creation_sessions for each row when (new.status = 'created')",
  ])("if this fails, nothing is saved: %s", async (write) => {
    await toReview();
    await writePrompt("My own words");
    const before = { row: await row(), ...(await counts()) };
    expect(before).toMatchObject({ agents: 0, versions: 0, builders: 0 });

    await refusing(write, () => expect(create()).rejects.toThrow());

    expect({ row: await row(), ...(await counts()) }).toEqual(before);
    agentIdOf(await create()); // and it can be tried again
    expect(await counts()).toMatchObject({ agents: 1, builders: 1 });
  });

  test("an AI version that's too long can't be created until a shorter edit is saved", async () => {
    const response = bakeryResponse();
    response.role = "x".repeat(12_001);
    const review = await toReview(response);
    const tooLong = review.problems.find((p) => p.code === "prompt_too_long");

    const refused = await create();

    expect(refused.error).toBe(tooLong?.message);
    expect(refused.error).toMatch(/Shorten it to 12,000 or fewer/);
    expect(await counts()).toMatchObject({ agents: 0, versions: 0 });

    const { state } = await writePrompt("Shorter");
    expect(at(state, "review").problems.map((p) => p.code)).not.toContain(
      "prompt_too_long",
    );
    const agentId = agentIdOf(await create());
    const found = await getAgent(scope, agentId);
    expect(found?.spec?.prompt).toBe("Shorter");
    expect(found?.agent.status).toBe("READY_FOR_REVIEW");
  });

  test("the AI builder opens with the description, the questions and their answers, without a call", async () => {
    await toReview();
    const agentId = agentIdOf(await create());
    vi.mocked(generateAgent).mockClear();

    const builder = await getBuilder(scope, agentId);

    const { messages, requirements } = builder!.session;
    expect(messages.map((m) => [m.role, m.text])).toEqual([
      ["user", INPUTS.description],
      ["assistant", "How do customers get their orders?"],
      ["user", "Home delivery"],
      ["assistant", "Do you make custom cakes?"],
      ["user", "Yes; Photo cakes need 2 days"],
      ["assistant", "How do customers pay?"],
      ["user", "(Skipped)"],
      [
        "assistant",
        "What happens when a customer has a problem with an order?",
      ],
      ["user", "Ask the owner"],
      ["assistant", "Should the agent handle complaints itself?"],
      ["user", "Yes, note them down"],
      ["assistant", expect.stringContaining("Tell me what you'd like")],
    ]);
    expect(requirements).toMatchObject({
      agent_name: "Sweet Bakes orders",
      purpose: "Take orders and answer questions.",
      primary_language: "te-IN",
      business_name: null, // not known on its own, so not made up
      business_type: null,
      max_call_minutes: null,
      business_info: [
        "How do customers get their orders? Home delivery",
        "Do you make custom cakes? Yes; Photo cakes need 2 days",
        "What happens when a customer has a problem with an order? Ask the owner",
        "Should the agent handle complaints itself? Yes, note them down",
      ],
    });
    expect(stillNeeded(requirements).map((n) => n.label)).toEqual([
      "The business",
    ]);
    expect(await answerBuilder(scope, agentId)).toBeUndefined();
    expect(generateAgent).not.toHaveBeenCalled();
  });
});
