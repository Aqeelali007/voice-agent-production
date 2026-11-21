import {
  AgentSpec,
  type Language,
  validateWorkflow,
} from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { cache } from "react";

import { agents, builderSessions } from "@/db/schema";
import { agentTypeLabel } from "@/lib/format";
import {
  audit,
  createAgent,
  lockDraft,
  settleDesignStatus,
  transition,
  writeDraft,
} from "@/server/agents/agents";
import { BuilderError, design, discover } from "@/server/builder/model";
import { blockers, withDefaults } from "@/server/builder/requirements";
import {
  type Draft,
  EMPTY_REQUIREMENTS,
  type Requirements,
  toAgentSpec,
} from "@/server/builder/schemas";
import { listDocuments } from "@/server/knowledge/documents";
import { usableFacts } from "@/server/knowledge/facts";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { SARVAM_VOICES } from "@/server/voice-library/sarvam";

// The builder's flow: describe → conversation (discover) → generate (design) → a draft version.
// Model calls happen outside database transactions; a failed call leaves the conversation as it was,
// so the user can try again.

const PLACEHOLDER_NAME = "New agent";

/** Creates an agent from the user's first description and runs the builder's first turn. */
export async function startBuilder(
  scope: OrgScope,
  input: { type: string | null; description: string },
) {
  const opening = input.type
    ? `I want a ${agentTypeLabel(input.type).toLowerCase()} agent. ${input.description}`
    : input.description;
  const agentId = await createAgent(scope, PLACEHOLDER_NAME);
  await withOrg(scope.organizationId, async (tx) => {
    await transition(tx, agentId, "DRAFT", "start_configuring");
    await tx.insert(builderSessions).values({
      agentId,
      organizationId: scope.organizationId,
      messages: [{ role: "user", text: opening }],
      requirements: EMPTY_REQUIREMENTS,
    });
  });
  return { agentId, error: await answer(scope, agentId) };
}

/** The agent and its builder conversation, or undefined if either isn't in this workspace. */
export const getBuilder = cache((scope: OrgScope, agentId: string) =>
  withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .select({ agent: agents, session: builderSessions })
      .from(builderSessions)
      .innerJoin(agents, eq(agents.id, builderSessions.agentId))
      .where(eq(builderSessions.agentId, agentId));
    if (!row || row.agent.status === "ARCHIVED") return undefined;
    const requirements = withDefaults(row.session.requirements);
    return { ...row, session: { ...row.session, requirements } };
  }),
); // cache(): see getAgent

/** Adds the user's message and gets the builder's reply. Returns an error to show, if any. */
export async function sendMessage(
  scope: OrgScope,
  agentId: string,
  text: string,
) {
  const found = await getBuilder(scope, agentId);
  if (!found) return "This agent doesn't exist.";
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(builderSessions)
      .set({ messages: [...found.session.messages, { role: "user", text }] })
      .where(eq(builderSessions.agentId, agentId)),
  );
  return answer(scope, agentId);
}

/** Gets the builder's reply to the last user message (used again after a failed turn). */
export async function answer(scope: OrgScope, agentId: string) {
  const found = await getBuilder(scope, agentId);
  if (!found) return "This agent doesn't exist.";
  const { messages, requirements } = found.session;
  if (messages.at(-1)?.role !== "user") return undefined;

  let turn;
  try {
    turn = await discover(messages, requirements, await factsFor(scope));
  } catch (error) {
    if (error instanceof BuilderError) return error.message;
    throw error;
  }
  await withOrg(scope.organizationId, async (tx) => {
    // A field the user changed in the panel while the model was answering keeps the user's value.
    const [now] = await tx
      .select({ requirements: builderSessions.requirements })
      .from(builderSessions)
      .where(eq(builderSessions.agentId, agentId))
      .for("update");
    const stored = withDefaults(now?.requirements ?? requirements);
    const changed = (key: keyof Requirements) =>
      JSON.stringify(stored[key]) !== JSON.stringify(requirements[key]);
    const merged = Object.fromEntries(
      Object.keys(turn.requirements).map((key) => {
        const k = key as keyof Requirements;
        return [k, changed(k) ? stored[k] : turn.requirements[k]];
      }),
    ) as Requirements;
    await tx
      .update(builderSessions)
      .set({
        messages: [...messages, { role: "assistant", text: turn.reply }],
        requirements: merged,
        missing: turn.missing,
        ready: turn.ready,
      })
      .where(eq(builderSessions.agentId, agentId));
    // The agent's card shows what the builder has learned, filling blanks only (a design names it).
    const { agent } = found;
    await tx
      .update(agents)
      .set({
        name:
          agent.name === PLACEHOLDER_NAME && merged.agent_name
            ? merged.agent_name.slice(0, 80)
            : agent.name,
        type: agent.type ?? merged.agent_type,
        description: agent.description ?? merged.purpose,
      })
      .where(eq(agents.id, agentId));
  });
  return undefined;
}

/** Saves the user's own corrections to what the builder knows (no model call); other fields stay. */
export async function updateRequirements(
  scope: OrgScope,
  agentId: string,
  changes: Partial<Requirements>,
) {
  const found = await getBuilder(scope, agentId);
  if (!found) return "This agent doesn't exist.";
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(builderSessions)
      .set({ requirements: { ...found.session.requirements, ...changes } })
      .where(eq(builderSessions.agentId, agentId)),
  );
  return undefined;
}

/**
 * Designs the agent from the requirements and saves it as the draft version. Invalid output gets one
 * repair round; a draft whose flow still has problems is saved anyway (status CONFIGURING) so the
 * user can fix it in the editor, while one that isn't a valid spec at all is rejected.
 */
export async function generateDraft(scope: OrgScope, agentId: string) {
  const found = await getBuilder(scope, agentId);
  if (!found) return { error: "This agent doesn't exist." };
  const { session } = found;
  const blocking = blockers(session.requirements);
  if (blocking.length) return { error: `Not yet: ${blocking.join(" ")}` };

  let checked;
  try {
    const [facts, sources] = await Promise.all([
      factsFor(scope),
      readyDocuments(scope),
    ]);
    checked = check(await design(session.requirements, [], facts), sources);
    if (checked.problems.length)
      checked = better(
        checked,
        check(
          await design(session.requirements, checked.problems, facts),
          sources,
        ),
      );
  } catch (error) {
    if (error instanceof BuilderError) return { error: error.message };
    throw error;
  }
  const { problems } = checked;
  const limit = callLimitFor(session.requirements.max_call_minutes);
  const designed = checked.spec;
  if (!designed)
    return {
      error:
        "The builder couldn't produce a valid agent this time. Please try again.",
    };

  const saved = await withOrg(scope.organizationId, async (tx) => {
    const draft = await lockDraft(tx, agentId); // after an approval, the design becomes a new version
    if (!draft) return false;
    // The owner's call settings outlive a redesign; a longest call in the requirements sets the limit.
    const before = draft.version.spec;
    const call_limit = limit ?? before?.call_limit;
    const spec: AgentSpec = {
      ...designed,
      ...(call_limit && { call_limit }),
      ...(before?.handoff && { handoff: before.handoff }),
    };
    await writeDraft(tx, scope, draft, spec);
    await tx
      .update(agents)
      .set({
        name: spec.agent.name,
        type: spec.agent.type,
        description: spec.agent.purpose,
      })
      .where(eq(agents.id, agentId));
    await settleDesignStatus(tx, agentId, draft.agent.status, problems.length);
    await audit(tx, scope, "agent.designed", agentId, {
      problems: problems.length,
    });
    return true;
  });
  return saved
    ? { problems: problems.length }
    : { error: "This agent doesn't exist." };
}

type Checked = ReturnType<typeof check>;

/** The repair, unless it came back worse: a valid spec beats an invalid one, then fewer problems win. */
const better = (first: Checked, repair: Checked) =>
  Boolean(repair.spec) !== Boolean(first.spec)
    ? repair.spec
      ? repair
      : first
    : repair.problems.length <= first.problems.length
      ? repair
      : first;

/** The draft as a spec, plus every problem with it (shape first, then the call flow). */
export function check(
  draft: Draft,
  knowledgeSources: string[] = [],
): { spec?: AgentSpec; problems: string[] } {
  const parsed = AgentSpec.safeParse(
    toAgentSpec(draft, defaultVoice(draft.languages.primary), knowledgeSources),
  );
  if (!parsed.success)
    return {
      problems: parsed.error.issues.map(
        (i) => `${i.path.join(".")}: ${i.message}`,
      ),
    };
  return {
    spec: parsed.data,
    problems: validateWorkflow(parsed.data).map(
      (i) =>
        `${i.message}${i.node ? ` (step ${i.node})` : i.edge ? ` (connection ${i.edge})` : ""}`,
    ),
  };
}

const LANGUAGE_TAGS: Record<Language, string> = {
  "te-IN": "te",
  "hi-IN": "hi",
  "en-IN": "en",
};

/** The builder's "longest call" answer (1 to 60 minutes) as the spec's time limit, warned up to a minute before. */
export function callLimitFor(minutes: number | null): AgentSpec["call_limit"] {
  if (!minutes) return undefined;
  const max_seconds = Math.round(minutes * 60);
  return {
    max_seconds,
    warn_seconds: Math.min(60, Math.floor(max_seconds / 2)),
  };
}

/** A real Sarvam voice for the language, until the user chooses one (Phase 7). */
export function defaultVoice(language: Language): AgentSpec["voice"] {
  const tag = LANGUAGE_TAGS[language];
  const voice =
    SARVAM_VOICES.find(
      (v) => v.languageTag === tag && v.voiceId.endsWith("_conversation"),
    ) ??
    SARVAM_VOICES.find((v) => v.languageTag === tag) ??
    SARVAM_VOICES.find((v) => v.languageTag === null)!;
  return { provider: "sarvam", voice_id: voice.voiceId, speed: 1 };
}

/** The workspace's usable business facts (confirmed or undisputed), for the builder's prompts. */
async function factsFor(scope: OrgScope) {
  return (await usableFacts(scope)).map(
    ({ kind, subject, value, documentName }) => ({
      kind,
      subject,
      value,
      documentName,
    }),
  );
}

/** Documents that have been read; a generated agent answers from these. */
async function readyDocuments(scope: OrgScope) {
  return (await listDocuments(scope))
    .filter((d) => d.status === "ready")
    .map((d) => d.id);
}
