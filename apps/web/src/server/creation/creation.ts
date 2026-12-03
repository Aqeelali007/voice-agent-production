import { createHash, randomUUID } from "node:crypto";

import {
  AgentSpec,
  type Language,
  type WorkflowIssue,
} from "@voice/agent-config";
import { and, eq, sql } from "drizzle-orm";

import { builderSessions, creationSessions } from "@/db/schema";
import { insertAgent } from "@/server/agents/agents";
import { mapToolsToNative } from "@/server/agents/tools";
import {
  buildAgent,
  type CreationQuestion,
  questionsFor,
} from "@/server/builder/build-agent";
import {
  defaultVoice,
  factsFor,
  openingFor,
  readyDocuments,
  startingSession,
} from "@/server/builder/builder";
import {
  builderConfigured,
  BuilderError,
  generateAgent,
  GENERATION_TIMEOUT_MS,
  NOT_SET_UP,
} from "@/server/builder/model";
import type { Answers } from "@/server/builder/schemas";
import { overLimit } from "@/server/rate-limit";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";

// Making a new agent (tasks/agent-creation-plan.md): describe → one AI call → questions → review → create.
// It's all saved here, so a refresh, a second tab or a crash loses nothing. Every change locks the session's
// row and raises its revision, including when a run ends, and every request names the revision it saw. So a
// replayed or out-of-date request can't start a run or overwrite anything.

/** A run still going after this has crashed: no AI call lasts this long. */
export const STALE_MS = GENERATION_TIMEOUT_MS + 60_000;

const OUTDATED = {
  error: "This page was out of date, so nothing was saved. Here's the latest.",
  outdated: true as const,
};
const NOT_FOUND = "This setup doesn't exist. Start a new one.";
const ALREADY_CREATED = "This agent has already been created.";
const WRONG_STEP = "That can't be changed at this step.";
const STOPPED = "The builder stopped before it finished. Please try again.";
const UNEXPECTED = "The builder ran into a problem. Please try again.";

export type CreationInputs = {
  type: AgentSpec["agent"]["type"] | null;
  description: string;
  language: Language | null; // null: not sure yet
};

type Review = {
  spec: AgentSpec; // without its prompt, which is below
  prompt: string; // the one Create Agent saves
  aiPrompt: string;
  edited: boolean;
  answersChanged: boolean; // the AI's version has changed since the edit began, so the edit may miss an answer
  unanswered: string[];
  problems: WorkflowIssue[];
};

/**
 * A session as the browser may see it. `position` is 0 for the description, 1 to n for the questions, and
 * n + 1 for the review. Before the review, only the questions come from the AI's response.
 */
export type CreationState =
  | { stage: "not_found" }
  | {
      stage: "prompt";
      revision: number;
      inputs: CreationInputs;
      error: string | null; // why the last run failed
    }
  | { stage: "generating"; revision: number; inputs: CreationInputs } // the run's own
  | {
      stage: "questions";
      revision: number;
      position: number;
      questions: CreationQuestion[];
      answers: Answers;
    }
  | ({ stage: "review"; revision: number; position: number } & Review)
  | { stage: "created"; agentId: string };

/** What a request returns: the latest state and, if it was refused, why. A refused request changes nothing. */
export type CreationResult = {
  state: CreationState;
  error?: string;
  outdated?: true; // refused because the page had an older revision
};

type Session = typeof creationSessions.$inferSelect;
type Changes = Partial<typeof creationSessions.$inferInsert>;
type Outcome = Omit<CreationResult, "state"> & { row?: Session };
/** The session, and the revision the page last saw (0: the session doesn't exist yet). */
type Seen = { sessionId: string; revision: number };

/** A session in this workspace that this member started. */
const mine = (scope: OrgScope, id: string) =>
  and(
    eq(creationSessions.organizationId, scope.organizationId),
    eq(creationSessions.createdBy, scope.userId),
    eq(creationSessions.id, id),
  );

/** Changes a session whose row is locked. */
async function change(tx: Tx, scope: OrgScope, row: Session, changes: Changes) {
  const [next] = await tx
    .update(creationSessions)
    .set({ ...changes, revision: row.revision + 1 })
    .where(mine(scope, row.id))
    .returning();
  return next!;
}

/**
 * The member's session, locked for the transaction. A crashed run is saved as failed here, so only a
 * request made after that can start another.
 */
async function lockSession(tx: Tx, scope: OrgScope, id: string) {
  const [row] = await tx
    .select()
    .from(creationSessions)
    .where(mine(scope, id))
    .for("update");
  return row?.status === "generating" &&
    Date.now() - row.runStartedAt.getTime() > STALE_MS
    ? change(tx, scope, row, { status: "failed", error: STOPPED })
    : row;
}

/** How far the owner may go: to the first question they haven't answered or skipped, or else the review. */
function furthest(questions: CreationQuestion[], answers: Answers) {
  const open = questions.findIndex(({ id }) => {
    // hasOwn: an id can be the name of something every object has, like "constructor"
    const answer = Object.hasOwn(answers, id) ? answers[id] : undefined;
    return !(answer?.skipped || answer?.options.length || answer?.text.trim());
  });
  return (open < 0 ? questions.length : open) + 1;
}

/** Where the owner is. Whatever position is saved, that's never past a question that's still open. */
function progress(row: Session) {
  const questions = row.response ? questionsFor(row.response) : [];
  const position = row.response
    ? Math.min(row.position, furthest(questions, row.answers))
    : 0;
  const step =
    position === 0
      ? ("prompt" as const)
      : position <= questions.length
        ? ("questions" as const)
        : ("review" as const);
  return { step, questions, position };
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** What the review shows and Create Agent saves, always built again from the response and the answers. */
function review(row: Session, documentIds: string[]): Review {
  const { spec, prompt, unanswered, problems } = buildAgent(row.response!, {
    answers: row.answers,
    language: row.language,
    voiceFor: defaultVoice,
    documentIds,
  });
  const edited = row.promptEdit !== null;
  return {
    spec,
    prompt: row.promptEdit ?? prompt,
    aiPrompt: prompt,
    edited,
    answersChanged: edited && row.promptBase !== hash(prompt),
    unanswered,
    // That problem is about the AI's version, and an edit that's too long is never saved.
    problems: problems.filter((p) => !edited || p.code !== "prompt_too_long"),
  };
}

async function stateOf(
  scope: OrgScope,
  row: Session | undefined,
): Promise<CreationState> {
  if (!row) return { stage: "not_found" };
  if (row.agentId) return { stage: "created", agentId: row.agentId };
  const { revision, type, description, language, error, answers } = row;
  const inputs = { type, description, language };
  if (row.status === "generating")
    return { stage: "generating", revision, inputs };
  const { step, questions, position } = progress(row);
  if (step === "prompt") return { stage: step, revision, inputs, error };
  if (step === "questions")
    return { stage: step, revision, position, questions, answers };
  const documentIds = await readyDocuments(scope);
  return { stage: step, revision, position, ...review(row, documentIds) };
}

/** Where the member's session is now. */
export async function loadCreation(
  scope: OrgScope,
  sessionId: string,
): Promise<CreationState> {
  const row = await withOrg(scope.organizationId, (tx) =>
    lockSession(tx, scope, sessionId),
  );
  return stateOf(scope, row);
}

/**
 * Generate Agent and Try again. Joins a run that's still going, or returns to the result these inputs
 * already have. Otherwise, if the page is up to date, it starts a run: pass `run` to runGeneration(), once.
 */
export async function startGeneration(
  scope: OrgScope,
  { sessionId, revision, ...inputs }: Seen & CreationInputs,
): Promise<CreationResult & { run?: Session }> {
  const { row, ...result } = await withOrg(
    scope.organizationId,
    async (tx): Promise<Outcome & { run?: Session }> => {
      // The first request has no row to lock, so a second one waits here and then finds the first's row.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`creation:${scope.userId}:${sessionId}`}))`,
      );
      const row = await lockSession(tx, scope, sessionId);
      if (row?.agentId) return { row, error: ALREADY_CREATED };
      if (row?.status === "generating") return { row };
      const latest = revision === (row?.revision ?? 0);
      if (
        row?.status === "ready" &&
        row.type === inputs.type &&
        row.description === inputs.description &&
        row.language === inputs.language
      )
        // An old click doesn't move the owner back to the first question.
        return {
          row: latest ? await change(tx, scope, row, { position: 1 }) : row,
        };
      if (!latest) return { row, ...OUTDATED };
      if (!builderConfigured()) return { row, error: NOT_SET_UP };
      const limited = await overLimit("builder.generate", scope.userId, tx);
      if (limited) return { row, error: limited };

      const claim = {
        type: inputs.type,
        description: inputs.description,
        language: inputs.language,
        status: "generating" as const,
        runId: randomUUID(),
        runStartedAt: new Date(),
        error: null,
        response: null,
        answers: {},
        position: 0,
        promptEdit: null,
        promptBase: null,
      };
      if (row) {
        const run = await change(tx, scope, row, claim);
        return { row: run, run };
      }
      const [run] = await tx
        .insert(creationSessions)
        .values({
          ...claim,
          organizationId: scope.organizationId,
          createdBy: scope.userId,
          id: sessionId,
        })
        .returning();
      return { row: run, run };
    },
  );
  return { ...result, state: await stateOf(scope, row) };
}

/**
 * Makes a started run's one AI call, then saves the result or why it failed. It never throws or calls again.
 * If even the failure can't be saved, lockSession() ends the run once it's stale.
 */
export async function runGeneration(scope: OrgScope, run: Session) {
  try {
    const response = await generateAgent(
      openingFor(run),
      run.language,
      await factsFor(scope),
    );
    await finishRun(scope, run, { status: "ready", response, position: 1 });
  } catch (error) {
    const known = error instanceof BuilderError;
    if (!known) logFailure(run, error);
    await finishRun(scope, run, {
      status: "failed",
      error: known ? error.message : UNEXPECTED,
    }).catch((failure: unknown) => logFailure(run, failure));
  }
}

/** Ends this run, unless it has already ended (it went stale) or a newer one has replaced it. */
const finishRun = (scope: OrgScope, run: Session, changes: Changes) =>
  withOrg(scope.organizationId, (tx) =>
    tx
      .update(creationSessions)
      .set({ ...changes, revision: sql`${creationSessions.revision} + 1` })
      .where(
        and(
          mine(scope, run.id),
          eq(creationSessions.runId, run.runId),
          eq(creationSessions.status, "generating"),
        ),
      ),
  );

/** Logs where a run failed, without the message: a failed query's includes its values, like the response. */
function logFailure(run: Session, error: unknown) {
  const { name, message, stack, cause } =
    error instanceof Error ? error : new Error();
  console.error("agent generation failed", {
    run: run.runId,
    name,
    code: (cause as { code?: string } | undefined)?.code, // Postgres's, for a failed query
    at: stack?.replace(message, ""),
  });
}

/** Saves the changes `work` returns, or refuses with its error, if the page is up to date. */
async function save(
  scope: OrgScope,
  { sessionId, revision }: Seen,
  work: (row: Session, tx: Tx) => Changes | string | Promise<Changes | string>,
): Promise<CreationResult> {
  const { row, ...result } = await withOrg(
    scope.organizationId,
    async (tx): Promise<Outcome> => {
      const row = await lockSession(tx, scope, sessionId);
      if (!row) return { error: NOT_FOUND };
      if (row.agentId) return { row, error: ALREADY_CREATED };
      if (row.revision !== revision) return { row, ...OUTDATED };
      const changes = await work(row, tx);
      return typeof changes === "string"
        ? { row, error: changes }
        : { row: await change(tx, scope, row, changes) };
    },
  );
  return { ...result, state: await stateOf(scope, row) };
}

/**
 * Saves where the owner is going, with any answers given on the way. An empty answer takes back the saved
 * one. Going past a question needs an answer or a skip. The prompt edit never changes here.
 */
export const saveProgress = (
  scope: OrgScope,
  input: Seen & { position: number; answers?: Answers },
) =>
  save(scope, input, (row) => {
    const { step, questions } = progress(row);
    const given = Object.entries(input.answers ?? {});
    if (step === "prompt" || (step === "review" && given.length > 0))
      return WRONG_STEP;

    const answers = { ...row.answers };
    for (const [id, answer] of given) {
      const question = questions.find((q) => q.id === id);
      const options = [...new Set(answer.options)];
      if (
        !question ||
        options.some((o) => !question.options.includes(o)) ||
        (options.length > 1 && !question.multiple)
      )
        return "That isn't an answer to this question.";
      const text = answer.text.trim();
      if (answer.skipped)
        answers[id] = { skipped: true, options: [], text: "" };
      else if (text || options.length > 0)
        answers[id] = { skipped: false, options, text };
      else delete answers[id];
    }
    return input.position > furthest(questions, answers)
      ? "Answer or skip each question before you go on."
      : { answers, position: input.position };
  });

/** Saves the owner's prompt, which the caller has trimmed and checked. Null restores the AI's version. */
export const savePrompt = (
  scope: OrgScope,
  input: Seen & { prompt: string | null },
) =>
  save(scope, input, (row) => {
    if (progress(row).step !== "review") return WRONG_STEP;
    const { aiPrompt, edited } = review(row, []);
    return input.prompt === null || input.prompt === aiPrompt
      ? { promptEdit: null, promptBase: null }
      : {
          promptEdit: input.prompt,
          promptBase: edited ? row.promptBase : hash(aiPrompt),
        };
  });

/**
 * Create Agent: the agent and its version 1, its AI builder session, and the link from this session, all or
 * nothing. Asked again, it returns the same agent. It never approves the agent or puts it online.
 */
export async function createFromSession(
  scope: OrgScope,
  input: Seen,
): Promise<CreationResult> {
  const documentIds = await readyDocuments(scope);
  const result = await save(scope, input, async (row, tx) => {
    const { step, questions } = progress(row);
    if (step !== "review") return WRONG_STEP;
    const { spec, prompt, problems } = review(row, documentIds);
    const checked = AgentSpec.safeParse({ ...spec, prompt });
    if (!checked.success)
      return (
        problems.find((p) => p.code === "prompt_too_long")?.message ??
        "This agent isn't valid. Change an answer or the prompt, then try again."
      );

    const { name, type, purpose } = checked.data.agent;
    const fields = { name, type, description: purpose };
    const agentId = await insertAgent(tx, scope, fields, checked.data, [
      "agent.created",
      {},
    ]);
    const answered = questions.map(({ id, question }) => {
      const { options, text } = row.answers[id]!; // at the review, each has an answer or a skip
      return {
        question,
        answer: [...options, text].filter(Boolean).join("; "),
      };
    });
    await tx.insert(builderSessions).values(
      startingSession(scope, { id: agentId, ...fields }, checked.data, {
        messages: [
          { role: "user", text: openingFor(row) },
          ...answered.flatMap(({ question, answer }) => [
            { role: "assistant" as const, text: question },
            { role: "user" as const, text: answer || "(Skipped)" },
          ]),
        ],
        businessInfo: answered
          .filter(({ answer }) => answer)
          .map(({ question, answer }) => `${question} ${answer}`),
      }),
    );
    return { status: "created", agentId };
  });
  if (result.state.stage !== "created") return result;
  await mapToolsToNative(scope, result.state.agentId).catch(() => undefined); // no AI call
  return { state: result.state };
}
