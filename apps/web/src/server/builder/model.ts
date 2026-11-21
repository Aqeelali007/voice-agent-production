import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

import { env } from "@/env";
import {
  ANALYSIS_PROMPT,
  analysisInput,
  type BusinessFact,
  designInput,
  DESIGN_PROMPT,
  DISCOVERY_PROMPT,
  discoveryInput,
  JUDGE_PROMPT,
  judgeInput,
  PROPOSAL_PROMPT,
  proposalInput,
  SUMMARY_PROMPT,
  summaryInput,
} from "@/server/builder/prompts";
import {
  CallAnalysis,
  CallSummary,
  Draft,
  DiscoveryTurn,
  Judgement,
  Proposal,
  type Requirements,
} from "@/server/builder/schemas";

// The application AI. This file is the only place that talks to a model provider; everything else
// calls discover(), design(), judgeScenario(), summarizeCall(), analyseCall() and proposeImprovement(). Claude when ANTHROPIC_API_KEY is set; until then Sarvam (the
// founder's choice for now, 2026-11-11). BUILDER_MODEL overrides the provider's default model.

const CLAUDE_MODEL = "claude-haiku-5-5";
const SARVAM_MODEL = "glm5.3"; // finished designs with the most room to spare (live check, 2026-11-11)
const SARVAM_URL = "https://api.sarvam.ai/v2/chat/completions";

/** A failure to show the user as is: no stack traces, no provider internals. */
export class BuilderError extends Error {}

export type ChatMessage = { role: "user" | "assistant"; text: string };
type Turn = { role: "user" | "assistant"; content: string };
type Effort = "low" | "medium";

const provider = () =>
  env("ANTHROPIC_API_KEY")
    ? "claude"
    : env("SARVAM_API_KEY")
      ? "sarvam"
      : undefined;

export const builderConfigured = () => Boolean(provider());

/** One builder turn: the conversation so far (ending with the user's message) → reply + requirements. */
export function discover(
  history: ChatMessage[],
  requirements: Requirements,
  facts: BusinessFact[] = [],
) {
  const last = history.at(-1);
  if (last?.role !== "user")
    throw new Error("discover() needs the user's message last");
  const messages: Turn[] = [
    ...history.slice(0, -1).map((m) => ({ role: m.role, content: m.text })),
    { role: "user", content: discoveryInput(requirements, last.text, facts) },
  ];
  return complete(DISCOVERY_PROMPT, messages, DiscoveryTurn, "low");
}

/** A complete agent draft from the requirements and facts; `problems` asks for a corrected one. */
export function design(
  requirements: Requirements,
  problems: string[] = [],
  facts: BusinessFact[] = [],
) {
  return complete(
    DESIGN_PROMPT,
    [{ role: "user", content: designInput(requirements, problems, facts) }],
    Draft,
    "medium",
  );
}

/** A scenario test's call, judged against what the scenario expects (src/server/scenarios/). */
export function judgeScenario(...input: Parameters<typeof judgeInput>) {
  return complete(
    JUDGE_PROMPT,
    [{ role: "user", content: judgeInput(...input) }],
    Judgement,
    "low",
  );
}

/** A finished call's summary, as its agent's design asks (src/server/calls/). */
export function summarizeCall(...input: Parameters<typeof summaryInput>) {
  return complete(
    SUMMARY_PROMPT,
    [{ role: "user", content: summaryInput(...input) }],
    CallSummary,
    "low",
  );
}

/** A finished call, checked for the Improvement Center (src/server/improvements/). */
export function analyseCall(...input: Parameters<typeof analysisInput>) {
  return complete(
    ANALYSIS_PROMPT,
    [{ role: "user", content: analysisInput(...input) }],
    CallAnalysis,
    "low",
  );
}

/** The worded fix for a problem seen in several calls (src/server/improvements/). */
export function proposeImprovement(...input: Parameters<typeof proposalInput>) {
  return complete(
    PROPOSAL_PROMPT,
    [{ role: "user", content: proposalInput(...input) }],
    Proposal,
    "low",
  );
}

async function complete<T extends z.ZodType>(
  system: string,
  messages: Turn[],
  schema: T,
  effort: Effort,
): Promise<z.infer<T>> {
  const which = provider();
  if (!which)
    throw new BuilderError(
      "The builder isn't set up: add SARVAM_API_KEY (or ANTHROPIC_API_KEY) to the repo's .env.",
    );
  return which === "claude"
    ? claude(system, messages, schema, effort)
    : sarvam(system, messages, schema);
}

async function claude<T extends z.ZodType>(
  system: string,
  messages: Turn[],
  schema: T,
  effort: Effort,
): Promise<z.infer<T>> {
  const client = new Anthropic({ apiKey: env("ANTHROPIC_API_KEY") }); // retries 429/5xx/connection errors twice by default

  let response;
  try {
    response = await client.messages.parse({
      model: env("BUILDER_MODEL") ?? CLAUDE_MODEL,
      max_tokens: 16000,
      cache_control: { type: "ephemeral" }, // the fixed system prompt is cached between requests
      system,
      messages,
      output_config: { effort, format: zodOutputFormat(schema) },
    });
  } catch (error) {
    throw toBuilderError(error);
  }
  if (response.stop_reason === "refusal")
    throw new BuilderError(
      "The builder can't help with that request. Try describing it differently.",
    );
  if (response.stop_reason === "max_tokens" || !response.parsed_output)
    throw new BuilderError(
      "The builder's answer was cut off. Please try again.",
    );
  return response.parsed_output;
}

/** Sarvam's OpenAI-style chat API, with the answer held to the schema (strict JSON Schema). */
async function sarvam<T extends z.ZodType>(
  system: string,
  messages: Turn[],
  schema: T,
): Promise<z.infer<T>> {
  const key = env("SARVAM_API_KEY")!;
  const jsonSchema = { ...z.toJSONSchema(schema), $schema: undefined }; // JSON.stringify drops it
  let response: Response;
  try {
    response = await fetch(SARVAM_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "api-subscription-key": key,
      },
      body: JSON.stringify({
        model: env("BUILDER_MODEL") ?? SARVAM_MODEL,
        max_tokens: 16000,
        // Sarvam takes low, high or max; above low, its models spent the whole budget thinking.
        reasoning_effort: "low",
        messages: [{ role: "system", content: system }, ...messages],
        response_format: {
          type: "json_schema",
          json_schema: { name: "answer", schema: jsonSchema, strict: true },
        },
      }),
      signal: AbortSignal.timeout(300_000),
    });
  } catch {
    throw new BuilderError(
      "Couldn't reach the builder. Check the internet connection and try again.",
    );
  }
  if (!response.ok) {
    const detail = await response.text();
    if (response.status === 401 || response.status === 403)
      throw new BuilderError(
        "The builder's API key was rejected. Check SARVAM_API_KEY.",
      );
    if (response.status === 402)
      throw new BuilderError(
        "The builder's Sarvam credits have run out. Add credits, then try again.",
      );
    if (response.status === 429)
      throw new BuilderError(
        "The builder is busy right now. Please try again in a minute.",
      );
    console.error(
      "builder request failed",
      response.status,
      detail.slice(0, 500),
    );
    throw new BuilderError("The builder ran into a problem. Please try again.");
  }
  const body = (await response.json()) as {
    choices?: {
      finish_reason?: string;
      message?: { content?: string | null };
    }[];
  };
  const choice = body.choices?.[0];
  if (choice?.finish_reason === "length")
    throw new BuilderError(
      "The builder's answer was cut off. Please try again.",
    );
  const parsed = schema.safeParse(parseJson(choice?.message?.content));
  if (!parsed.success) {
    console.error(
      "builder answer didn't match the schema",
      parsed.error.message,
    );
    throw new BuilderError(
      "The builder's answer wasn't usable. Please try again.",
    );
  }
  return parsed.data;
}

function parseJson(text: string | null | undefined): unknown {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return undefined; // fails the schema check
  }
}

function toBuilderError(error: unknown) {
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  )
    return new BuilderError(
      "The builder's API key was rejected. Check ANTHROPIC_API_KEY.",
    );
  if (error instanceof Anthropic.RateLimitError)
    return new BuilderError(
      "The builder is busy right now. Please try again in a minute.",
    );
  if (error instanceof Anthropic.APIConnectionError)
    return new BuilderError(
      "Couldn't reach the builder. Check the internet connection and try again.",
    );
  if (error instanceof Anthropic.BadRequestError) {
    console.error("builder request rejected", error.message);
    return new BuilderError("The builder couldn't process this request.");
  }
  console.error("builder failed", error);
  return new BuilderError("The builder ran into a problem. Please try again.");
}
