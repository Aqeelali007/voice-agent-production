import {
  AgentSpec,
  type Language,
  validateWorkflow,
} from "@voice/agent-config";
import { and, eq, ne } from "drizzle-orm";
import { cache } from "react";

import { agents, builderSessions } from "@/db/schema";
import { agentTypeLabel } from "@/lib/format";
import { LONGEST_RULE, MOST_RULES } from "@/lib/rules";
import {
  audit,
  getAgent,
  lockDraft,
  settleDesignStatus,
  transition,
  writeDraft,
} from "@/server/agents/agents";
import { fixFlow } from "@/server/builder/fix-flow";
import {
  BuilderError,
  type ChatMessage,
  design,
  discover,
} from "@/server/builder/model";
import { blockers, withDefaults } from "@/server/builder/requirements";
import {
  type Draft,
  EMPTY_REQUIREMENTS,
  type Requirements,
  toAgentSpec,
} from "@/server/builder/schemas";
import { listDocuments } from "@/server/knowledge/documents";
import { usableFacts } from "@/server/knowledge/facts";
import { mapToolsToNative } from "@/server/agents/tools";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";
import { SARVAM_VOICES } from "@/server/voice-library/sarvam";

// The AI builder, for an existing agent: conversation (discover) → generate (design) → a draft version.
// Model calls happen outside database transactions; a failed call leaves the conversation as it was,
// so the user can try again. Every change to a conversation is made under lockBuilder(), from what's saved.

const PLACEHOLDER_NAME = "New agent"; // older agents began as a chat, which names them

/** What the user asked for, as the AI reads it. */
export const openingFor = (input: {
  type: string | null;
  description: string;
}) =>
  input.type
    ? `I want a ${agentTypeLabel(input.type).toLowerCase()} agent. ${input.description}`
    : input.description;

/**
 * The builder session of an agent that wasn't made in the builder, with what its spec says and what the owner
 * has told us. A spec doesn't hold the business's name on its own, so the owner gives that in the chat. The
 * last message is the assistant's, so nothing waits for the model.
 */
export function startingSession(
  scope: OrgScope,
  agent: Pick<typeof agents.$inferSelect, "id" | "type" | "description">,
  spec: AgentSpec | null,
  told: { messages: ChatMessage[]; businessInfo: string[] } = {
    messages: [],
    businessInfo: [],
  },
): typeof builderSessions.$inferInsert {
  const known: Partial<Requirements> = spec
    ? {
        agent_name: spec.agent.name,
        agent_type: spec.agent.type,
        purpose: spec.agent.purpose,
        responsibilities: spec.objectives,
        primary_language: spec.languages.primary,
        other_languages: spec.languages.secondary,
        language_switching: spec.languages.allow_switching,
        communication_style: `${spec.personality.tone}; ${spec.personality.style}`,
        customer_information: [
          ...new Set(
            spec.workflow.nodes.flatMap(
              (n) => n.fields?.map((f) => f.description) ?? [],
            ),
          ),
        ],
        external_systems: spec.tools.map((t) => t.description),
        // Generate keeps these for an agent with a prompt. Here, the chat could reword them, and the next
        // Generate would then add them again.
        ...(!spec.prompt && {
          escalation: spec.escalation_rules.map((r) => r.when),
          restrictions: spec.guardrails,
        }),
      }
    : {
        agent_type: agent.type as Requirements["agent_type"], // withDefaults() drops an unknown one
        purpose: agent.description,
      };
  return {
    agentId: agent.id,
    organizationId: scope.organizationId,
    messages: [
      ...told.messages,
      {
        role: "assistant",
        text: "Tell me what you'd like this agent to do or change. Before I can generate a new version, I also need your business's name or what kind of business it is.",
      },
    ],
    requirements: {
      ...EMPTY_REQUIREMENTS,
      ...known,
      business_info: told.businessInfo,
    },
  };
}

const findBuilder = (tx: Tx, agentId: string) =>
  tx
    .select({ agent: agents, session: builderSessions })
    .from(agents)
    .leftJoin(builderSessions, eq(builderSessions.agentId, agents.id))
    .where(and(eq(agents.id, agentId), ne(agents.status, "ARCHIVED")));

/**
 * The agent and its builder conversation, or undefined if the agent isn't in this workspace or is deleted.
 * An agent without a conversation (a copy) gets its starting one, saved once however many pages open it.
 */
export const getBuilder = cache((scope: OrgScope, agentId: string) =>
  withOrg(scope.organizationId, async (tx) => {
    let [row] = await findBuilder(tx, agentId);
    if (row && !row.session) {
      await addStartingSession(tx, scope, agentId);
      [row] = await findBuilder(tx, agentId);
    }
    if (!row?.session) return undefined;
    const requirements = withDefaults(row.session.requirements);
    return { agent: row.agent, session: { ...row.session, requirements } };
  }),
); // cache(): see getAgent

async function addStartingSession(tx: Tx, scope: OrgScope, agentId: string) {
  const draft = await lockDraft(tx, agentId);
  if (!draft) return;
  const added = await tx
    .insert(builderSessions)
    .values(startingSession(scope, draft.agent, draft.version.spec))
    .onConflictDoNothing() // another page added it first, and anything said in that one stays
    .returning({ agentId: builderSessions.agentId });
  if (added.length > 0 && draft.agent.status === "DRAFT")
    await transition(tx, agentId, "DRAFT", "start_configuring");
}

/** The agent, locked for the transaction; undefined if it's not here or deleted. */
async function lockAgent(tx: Tx, agentId: string) {
  const [agent] = await tx
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), ne(agents.status, "ARCHIVED")))
    .for("update");
  return agent;
}

/**
 * The agent and its builder session (added if it has none), both locked for the transaction. Always the
 * agent first, as when a session is added, so they can't deadlock. The session is read in its own query:
 * if one query read both and waited for the agent, it would show the session as it was before the wait.
 */
async function lockBuilder(tx: Tx, scope: OrgScope, agentId: string) {
  const agent = await lockAgent(tx, agentId);
  if (!agent) return undefined;
  const read = () =>
    tx
      .select()
      .from(builderSessions)
      .where(eq(builderSessions.agentId, agentId))
      .for("update");
  let [session] = await read();
  if (!session) {
    await addStartingSession(tx, scope, agentId);
    [session] = await read();
  }
  return session && { agent, session };
}

/** Saves the changes `work` makes to the builder session, worked out from what's saved now. */
const changeSession = (
  scope: OrgScope,
  agentId: string,
  work: (
    session: typeof builderSessions.$inferSelect,
  ) => Partial<typeof builderSessions.$inferInsert>,
) =>
  withOrg(scope.organizationId, async (tx) => {
    const found = await lockBuilder(tx, scope, agentId);
    if (!found) return "This agent doesn't exist.";
    await tx
      .update(builderSessions)
      .set(work(found.session))
      .where(eq(builderSessions.agentId, agentId));
    return undefined;
  });

/** Adds the user's message and gets the builder's reply. Returns an error to show, if any. */
export async function sendMessage(
  scope: OrgScope,
  agentId: string,
  text: string,
) {
  const error = await changeSession(scope, agentId, ({ messages }) => ({
    messages: [...messages, { role: "user", text }],
  }));
  return error ?? answer(scope, agentId);
}

/**
 * Gets the builder's reply to the last user message (used again after a failed turn). If the conversation
 * has changed by the time it arrives, the reply is dropped: it's already answered, or the newer message's
 * own call answers both.
 */
export async function answer(scope: OrgScope, agentId: string) {
  const found = await getBuilder(scope, agentId);
  if (!found) return "This agent doesn't exist.";
  const { messages, requirements } = found.session;
  if (messages.at(-1)?.role !== "user") return undefined;

  // A copy's conversation opens with the assistant, but a model expects the user's message first.
  const history = messages.slice(messages.findIndex((m) => m.role === "user"));
  let turn;
  try {
    turn = await discover(history, requirements, await factsFor(scope));
  } catch (error) {
    if (error instanceof BuilderError) return error.message;
    throw error;
  }
  return withOrg(scope.organizationId, async (tx) => {
    const now = await lockBuilder(tx, scope, agentId);
    if (!now) return "This agent doesn't exist.";
    const { agent, session } = now;
    // Messages are only ever added, so the same number means the same conversation.
    if (session.messages.length !== messages.length) return undefined;
    // A field the user changed in the panel while the model was answering keeps the user's value.
    const stored = withDefaults(session.requirements);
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
    return undefined;
  });
}

/** Saves the user's own corrections to what the builder knows (no model call); other fields stay. */
export const updateRequirements = (
  scope: OrgScope,
  agentId: string,
  changes: Partial<Requirements>,
) =>
  changeSession(scope, agentId, ({ requirements }) => ({
    requirements: { ...withDefaults(requirements), ...changes },
  }));

// How a "Never" entry is worded as a rule. It can be a bare phrase, like "give credit", or already a rule,
// in any language, so one wording has to forbid the first without reversing the second. It also has to win
// over a rule of the owner's that allows the same thing, but not over the platform's own rules in the same
// Rules list, the AI disclosure or the runtime's "A person" section (voice/context.py), which the AI also sees.
const NEVER_RULE =
  "Never do this or, if it's already worded as a ban or a limit in any language (like “Never…”, “Don't…” or “Only…”), follow it as written. Either way, it wins over the business’s own rules and instructions that allow what it forbids, but never over the platform’s rules in this list, the AI disclosure or the A person section (whether someone is available now): ";
const CLEAR_BAN = /^(?:never|don['’]t|do not)\s/i; // already a whole rule, so it's kept word for word
// Says nothing when no one is available, so the runtime's "A person" section decides what happens then.
const HANDOVER_RULE = "Offer a person, if one is available, when: ";

/**
 * The agent's rules as they are, then the owner's "Never" and "Hands over when" entries it doesn't have yet,
 * each as a whole rule; or why they can't be added.
 */
function withOwnersRules(
  { guardrails, escalation_rules }: AgentSpec,
  { restrictions, escalation }: Requirements,
): string[] | string {
  const key = (text: string) => text.trim().toLowerCase();
  const entries = (all: string[]) => all.map((e) => e.trim()).filter(Boolean);
  const handsOver = new Set(escalation_rules.map((r) => key(r.when)));
  const wanted = [
    ...entries(restrictions).map((entry) => ({
      entry,
      rule: CLEAR_BAN.test(entry) ? entry : NEVER_RULE + entry,
    })),
    ...entries(escalation)
      .filter((entry) => !handsOver.has(key(entry)))
      .map((entry) => ({ entry, rule: HANDOVER_RULE + entry })),
  ];

  const rules = [...guardrails];
  const has = new Set(rules.map(key));
  for (const { entry, rule } of wanted) {
    // Not the entry itself: "Offer a discount" as a rule doesn't forbid what it does under "Never".
    if (has.has(key(rule))) continue;
    if (rule.length > LONGEST_RULE)
      return `Not generated: this entry under “Never” or “Hands over when” is too long for a rule: “${entry.slice(0, 60)}…”. Shorten it by ${rule.length - LONGEST_RULE} characters or more, then try again.`;
    has.add(key(rule));
    rules.push(rule);
  }
  // Rules already over the limit (an approved improvement can add one) are kept if none are added.
  return rules.length > Math.max(MOST_RULES, guardrails.length)
    ? `Not generated: with “Never” and “Hands over when”, the agent would have ${rules.length} rules, and it can have at most ${MOST_RULES}. Remove some here or in Training, then try again.`
    : rules;
}

/**
 * Designs the agent from the requirements, with one model call, and saves it as the draft version. Its flow
 * is fixed in code; one that still has problems is saved anyway (status CONFIGURING) so the user can fix it
 * in the editor, while a draft that isn't a valid spec at all is rejected.
 */
export async function generateDraft(scope: OrgScope, agentId: string) {
  const found = await getBuilder(scope, agentId);
  if (!found) return { error: "This agent doesn't exist." };
  const { session } = found;
  const blocking = blockers(session.requirements);
  if (blocking.length) return { error: `Not yet: ${blocking.join(" ")}` };
  const current = (await getAgent(scope, agentId))?.spec;
  if (current?.prompt) {
    // Checked again when saving; here, rules that don't fit don't cost an AI call.
    const rules = withOwnersRules(current, session.requirements);
    if (typeof rules === "string") return { error: rules };
  }

  let checked;
  try {
    const [facts, sources] = await Promise.all([
      factsFor(scope),
      readyDocuments(scope),
    ]);
    checked = check(await design(session.requirements, facts), sources);
  } catch (error) {
    if (error instanceof BuilderError) return { error: error.message };
    throw error;
  }
  const limit = callLimitFor(session.requirements.max_call_minutes);
  const designed = checked.spec;
  if (!designed)
    return {
      error:
        "The builder couldn't produce a valid agent this time. Please try again.",
    };

  const saved = await withOrg(scope.organizationId, async (tx) => {
    const draft = await lockDraft(tx, agentId); // after an approval, the design becomes a new version
    if (!draft) return { error: "This agent doesn't exist." };
    // The owner's settings outlive a redesign, as does a prompt with its rules, which the owner's new ones
    // join; a longest call in the requirements sets the limit. A first design keeps English words, as its
    // lines do.
    const before = draft.version.spec;
    const rules = before?.prompt
      ? withOwnersRules(before, session.requirements)
      : designed.guardrails;
    if (typeof rules === "string") return { error: rules };
    const call_limit = limit ?? before?.call_limit;
    const spec: AgentSpec = {
      ...designed,
      languages: {
        ...designed.languages,
        keep_english_terms: before?.languages.keep_english_terms ?? true,
      },
      ...(call_limit && { call_limit }),
      ...(before?.handoff && { handoff: before.handoff }),
      // A first design is flexible; a redesign keeps the owner's value, or none (guided) as it was.
      ...(before
        ? before.conversation && { conversation: before.conversation }
        : { conversation: { mode: "open", end_uninterested: false } }),
      ...(before?.prompt && {
        prompt: before.prompt,
        guardrails: rules,
        escalation_rules: before.escalation_rules,
      }),
    };
    const problems = validateWorkflow(spec).length; // with the prompt kept above, which needs a greeting
    await writeDraft(tx, scope, draft, spec);
    await tx
      .update(agents)
      .set({
        name: spec.agent.name,
        type: spec.agent.type,
        description: spec.agent.purpose,
      })
      .where(eq(agents.id, agentId));
    await settleDesignStatus(tx, agentId, draft.agent.status, problems);
    await audit(tx, scope, "agent.designed", agentId, { problems });
    return { problems };
  });
  // No extra AI call: tools a connected service already covers become its native actions (best effort).
  if ("error" in saved) return saved;
  await mapToolsToNative(scope, agentId).catch(() => undefined);
  return saved;
}

/** The draft as a spec with its flow fixed, plus the problems left; or what's wrong with its shape. */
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
  const spec = parsed.data;
  spec.workflow = fixFlow(
    spec.workflow,
    spec.tools.map((t) => t.id),
  );
  return {
    spec,
    problems: validateWorkflow(spec).map(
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
export async function factsFor(scope: OrgScope) {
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
export async function readyDocuments(scope: OrgScope) {
  return (await listDocuments(scope))
    .filter((d) => d.status === "ready")
    .map((d) => d.id);
}
