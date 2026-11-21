import { createHash } from "node:crypto";

import type { AgentSpec } from "@voice/agent-config";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { type ScenarioResult, scenarioRuns } from "@/db/schema";
import type { CallEvent } from "@/lib/call-events";
import { canonical } from "@/lib/versions";
import { getAgent, saveDraft } from "@/server/agents/agents";
import {
  BuilderError,
  builderConfigured,
  judgeScenario,
} from "@/server/builder/model";
import { sessionSpec } from "@/server/runtime/runtime";
import { readSessionToken, startTestSession } from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Scenario tests (SPEC-platform.md, testing): every test scenario in the agent's draft is played as a text
// call by the voice runtime (services/voice/voice/scenarios.py: a simulated caller and simulated tools
// against the real call flow), then judged here against what the scenario expects. A run is stored with
// the hash of the spec it tested; review needs a current run without critical failures.

const PARALLEL = 3; // scenarios played at once
const RUNTIME_WAIT_MS = 300_000; // the runtime gives up on a scenario after 4 minutes

/** What the runtime returns for one scenario; checked, since it crosses a service boundary. */
const Played = z.object({
  events: z.array(z.looseObject({ type: z.string() })),
  ended_by: z.enum(["agent", "caller", "turn_limit"]).optional(),
  error: z.string().optional(),
});

export const specHash = (spec: AgentSpec) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(spec)))
    .digest("hex");

const NewScenario = z.strictObject({
  name: z.string().trim().min(1).max(80),
  caller: z.string().trim().min(1).max(1000),
  expect: z.string().trim().min(1).max(1000),
});

export const MOST_SCENARIOS = 20; // each run plays them all, on the owner's model credits
class TooManyScenarios extends Error {}

/** Adds a test scenario to the agent's draft, as written on the Test page (often from a customer personality). */
export async function addScenario(
  scope: OrgScope,
  agentId: string,
  input: unknown,
): Promise<{ error?: string; problems?: number }> {
  const parsed = NewScenario.safeParse(input);
  if (!parsed.success)
    return {
      error:
        "Not added: fill in the name (up to 80 characters), the caller and what should happen (up to 1000 each).",
    };
  try {
    return await saveDraft(
      scope,
      agentId,
      (draft) => {
        // Counted on the locked draft, so two adds at once can't pass the limit; throwing rolls back.
        if (draft.test_scenarios.length >= MOST_SCENARIOS)
          throw new TooManyScenarios();
        return { test_scenarios: [...draft.test_scenarios, parsed.data] };
      },
      "agent.scenario_added",
    );
  } catch (error) {
    if (!(error instanceof TooManyScenarios)) throw error;
    return {
      error: `Not added: the draft already has ${MOST_SCENARIOS} test scenarios, the most it can have.`,
    };
  }
}

/** Plays and judges every scenario of the agent's draft, and stores the run. Takes a minute or two. */
export async function runScenarios(
  scope: OrgScope,
  agentId: string,
): Promise<{ error?: string }> {
  const found = await getAgent(scope, agentId);
  const versionId = found?.agent.draftVersionId;
  if (!found?.spec || !versionId)
    return { error: "Generate the agent with the builder first." };
  const { spec } = found;
  if (spec.test_scenarios.length === 0)
    return {
      error:
        "This draft has no test scenarios. Generate it again with the builder to get some.",
    };
  if (!builderConfigured())
    return {
      error:
        "Judging the tests needs SARVAM_API_KEY (or ANTHROPIC_API_KEY) in the repo's .env.",
    };
  const session = await startTestSession(scope, agentId);
  if (!session.token) return { error: session.error };
  const facts = (await sessionSpec(readSessionToken(session.token)!))?.facts;

  const results: ScenarioResult[] = [];
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < spec.test_scenarios.length; i = next++) {
      const scenario = spec.test_scenarios[i]!;
      const played = await play(session.runtimeUrl, session.token, i);
      results[i] = {
        ...scenario,
        ...(await judge(spec, facts ?? [], i, played)),
      };
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));

  await withOrg(scope.organizationId, (tx) =>
    tx.insert(scenarioRuns).values({
      organizationId: scope.organizationId,
      agentId,
      versionId,
      specHash: specHash(spec),
      results,
      createdBy: scope.userId,
    }),
  );
  return {};
}

async function play(
  runtimeUrl: string,
  token: string,
  index: number,
): Promise<z.infer<typeof Played>> {
  let response: Response;
  try {
    response = await fetch(`${runtimeUrl}/scenarios/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session: token, scenario: index }),
      signal: AbortSignal.timeout(RUNTIME_WAIT_MS),
    });
  } catch {
    return {
      events: [],
      error: `The voice runtime at ${runtimeUrl} can't be reached. Is it running?`,
    };
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const detail = z.object({ detail: z.string() }).safeParse(body);
    return {
      events: [],
      error: detail.success
        ? detail.data.detail
        : `The voice runtime answered ${response.status}.`,
    };
  }
  const played = Played.safeParse(body);
  return played.success
    ? played.data
    : { events: [], error: "The voice runtime's answer wasn't usable." };
}

async function judge(
  spec: AgentSpec,
  facts: { kind: string; subject: string; value: string }[],
  index: number,
  played: z.infer<typeof Played>,
): Promise<Omit<ScenarioResult, "name" | "caller" | "expect">> {
  const events = played.events as CallEvent[];
  if (played.error || !played.ended_by)
    return {
      verdict: "error",
      reason: played.error ?? "The test didn't finish.",
      events,
    };
  try {
    const { verdict, reason, suggestion } = await judgeScenario(
      spec,
      facts,
      spec.test_scenarios[index]!,
      events,
      played.ended_by,
    );
    return {
      verdict,
      reason,
      ...(verdict !== "pass" &&
        suggestion.trim() && {
          suggestion: suggestion.trim().slice(0, 500),
        }),
      events,
      endedBy: played.ended_by,
    };
  } catch (error) {
    if (!(error instanceof BuilderError)) throw error;
    return { verdict: "error", reason: error.message, events };
  }
}

/**
 * The agent's latest scenario run of this exact spec (`current`), whichever version held it, so a restored
 * version keeps its tests; else its latest run, out of date. With the run's critical failures.
 */
export async function latestScenarioRun(
  scope: OrgScope,
  agentId: string,
  spec: AgentSpec,
) {
  const hash = specHash(spec);
  const [run] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select()
      .from(scenarioRuns)
      .where(eq(scenarioRuns.agentId, agentId))
      .orderBy(
        desc(sql`${scenarioRuns.specHash} = ${hash}`),
        desc(scenarioRuns.createdAt),
      )
      .limit(1),
  );
  if (!run) return undefined;
  return {
    results: run.results,
    createdAt: run.createdAt,
    current: run.specHash === hash,
    critical: run.results.filter((r) => r.verdict === "critical").length,
  };
}
