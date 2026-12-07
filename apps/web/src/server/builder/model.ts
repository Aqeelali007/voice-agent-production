import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { Language } from "@voice/agent-config";
import { z } from "zod";

import { env } from "@/env";
import { isUsable } from "@/server/builder/build-agent";
import {
  ANALYSIS_PROMPT,
  analysisInput,
  type BusinessFact,
  designInput,
  DESIGN_PROMPT,
  DISCOVERY_PROMPT,
  discoveryInput,
  GENERATE_PROMPT,
  generateInput,
  PROPOSAL_PROMPT,
  proposalInput,
  RECORD_PROMPT,
  SUMMARY_PROMPT,
  summaryInput,
} from "@/server/builder/prompts";
import {
  CallAnalysis,
  CallSummary,
  CallSummaryWithRecords,
  Draft,
  DiscoveryTurn,
  GeneratedAgent,
  Proposal,
  type Requirements,
} from "@/server/builder/schemas";

// The application AI. This file is the only place that talks to a model provider; everything else
// calls generateAgent(), discover(), design(), summarizeCall(), analyseCall() and proposeImprovement().
// Claude when ANTHROPIC_API_KEY is set; until then Sarvam (the founder's choice for now, 2026-11-11).
// BUILDER_MODEL overrides the provider's default model.

const CLAUDE_MODEL = "claude-haiku-5-5";
const SARVAM_MODEL = "glm5.3"; // finished designs with the most room to spare (live check, 2026-11-11)
const SARVAM_URL = "https://api.sarvam.ai/v2/chat/completions";

// Output limits, which count the model's thinking too. A whole agent needs much more room than a reply.
// Claude's current models write up to 128K (https://platform.claude.com/docs/en/models/overview). Sarvam
// takes any limit that fits glm5.3's context of about 1M tokens with the prompt
// (https://docs.sarvam.ai/api/token-factory/models/glm-5-3); 32000 hasn't been tried live.
const MAX_TOKENS = 16000;
const AGENT_MAX_TOKENS = { claude: 64000, sarvam: 32000 };
/** The longest Claude may stream one agent. Sarvam's limit is shorter, so no generation outlasts this. */
export const GENERATION_TIMEOUT_MS = 600_000;
// Sarvam's answer isn't streamed, so nothing arrives until it's done, and Node's fetch gives up after 5
// minutes without a reply (undici's headersTimeout). Just under that, so the error can say what happened.
// shortcut: an answer that takes longer fails; stream Sarvam too if that happens.
const SARVAM_TIMEOUT_MS = 295_000;
const GATEWAY_TIMEOUT_MS = 300_000; // a streamed reply that isn't an agent

export const NOT_SET_UP =
  "The builder isn't set up: add SARVAM_API_KEY (or ANTHROPIC_API_KEY) to the repo's .env.";

/** A failure to show the user as is: no stack traces, no provider internals. */
export class BuilderError extends Error {}

export type ChatMessage = { role: "user" | "assistant"; text: string };
type Turn = { role: "user" | "assistant"; content: string };
type Effort = "low" | "medium";

const provider = () =>
  env("BUILDER_BASE_URL") && env("BUILDER_API_KEY")
    ? "gateway"
    : env("ANTHROPIC_API_KEY")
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

/** A complete agent draft from the requirements and facts, in exactly one request. */
export function design(requirements: Requirements, facts: BusinessFact[] = []) {
  return complete(
    DESIGN_PROMPT,
    [{ role: "user", content: designInput(requirements, facts) }],
    Draft,
    "medium",
    true,
  );
}

/**
 * A new agent's questions, flow and prompt content (buildAgent makes the agent), in exactly one request.
 * `language` is the owner's choice, or null for "not sure yet". A response that can't become an agent
 * with any answers is a BuilderError.
 */
export async function generateAgent(
  description: string,
  language: Language | null,
  facts: BusinessFact[] = [],
): Promise<GeneratedAgent> {
  const response = await complete(
    GENERATE_PROMPT,
    [{ role: "user", content: generateInput(description, language, facts) }],
    GeneratedAgent,
    "medium",
    true,
  );
  if (!isUsable(response)) {
    console.error("the generated agent has no steps or no purpose");
    throw notUsable();
  }
  return response;
}

/** A finished call's summary, as its agent's design asks (src/server/calls/). */
export async function summarizeCall(...input: Parameters<typeof summaryInput>) {
  const records = input[3]?.length;
  const answer = await complete(
    records ? SUMMARY_PROMPT + RECORD_PROMPT : SUMMARY_PROMPT,
    [{ role: "user", content: summaryInput(...input) }],
    records ? CallSummaryWithRecords : CallSummary,
    "low",
  );
  return {
    summary: answer.summary,
    record_inputs:
      "record_inputs" in answer
        ? (answer.record_inputs as { tool: string; input_json: string }[])
        : [],
  };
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

/** `agent`: a whole agent in one request: a longer answer, and never sent again by itself. */
async function complete<T extends z.ZodType>(
  system: string,
  messages: Turn[],
  schema: T,
  effort: Effort,
  agent = false,
): Promise<z.infer<T>> {
  const which = provider();
  if (!which) throw new BuilderError(NOT_SET_UP);
  if (which === "gateway") return gateway(system, messages, schema, agent);
  return which === "claude"
    ? claude(system, messages, schema, effort, agent)
    : sarvam(system, messages, schema, agent);
}

async function claude<T extends z.ZodType>(
  system: string,
  messages: Turn[],
  schema: T,
  effort: Effort,
  agent: boolean,
): Promise<z.infer<T>> {
  const client = new Anthropic({ apiKey: env("ANTHROPIC_API_KEY") }); // retries 429/5xx/connection errors twice by default
  // The schema without the SDK's parser, which throws on a cut-off or refused answer before stop_reason
  // can be checked.
  const { type, schema: format } = zodOutputFormat(schema);
  const request = {
    model: env("BUILDER_MODEL") ?? CLAUDE_MODEL,
    cache_control: { type: "ephemeral" as const }, // the fixed system prompt is cached between requests
    system,
    messages,
    output_config: { effort, format: { type, schema: format } },
  };

  let response;
  try {
    response = agent
      ? await client.messages
          .stream(
            { ...request, max_tokens: AGENT_MAX_TOKENS.claude },
            {
              maxRetries: 0,
              signal: AbortSignal.timeout(GENERATION_TIMEOUT_MS),
            },
          )
          .finalMessage()
      : await client.messages.create({ ...request, max_tokens: MAX_TOKENS });
  } catch (error) {
    throw toBuilderError(error);
  }
  if (response.stop_reason === "refusal") throw refused();
  if (response.stop_reason === "max_tokens") throw cutOff();
  return parseAnswer(
    schema,
    response.content.find((block) => block.type === "text")?.text,
  );
}

/** Sarvam's OpenAI-style chat API, with the answer held to the schema (strict JSON Schema). */
async function sarvam<T extends z.ZodType>(
  system: string,
  messages: Turn[],
  schema: T,
  agent: boolean,
): Promise<z.infer<T>> {
  const key = env("SARVAM_API_KEY")!;
  const jsonSchema = { ...z.toJSONSchema(schema), $schema: undefined }; // JSON.stringify drops it
  let response: Response;
  let answer: string;
  try {
    response = await fetch(SARVAM_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "api-subscription-key": key,
      },
      body: JSON.stringify({
        model: env("BUILDER_MODEL") ?? SARVAM_MODEL,
        max_tokens: agent ? AGENT_MAX_TOKENS.sarvam : MAX_TOKENS,
        // Sarvam takes low, high or max; above low, its models spent the whole budget thinking.
        reasoning_effort: "low",
        messages: [{ role: "system", content: system }, ...messages],
        response_format: {
          type: "json_schema",
          json_schema: { name: "answer", schema: jsonSchema, strict: true },
        },
      }),
      signal: AbortSignal.timeout(SARVAM_TIMEOUT_MS),
    });
    answer = await response.text();
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError")
      throw tookTooLong();
    throw new BuilderError(
      "Couldn't reach the builder. Check the internet connection and try again.",
    );
  }
  if (!response.ok) {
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
      answer.slice(0, 500),
    );
    throw new BuilderError("The builder ran into a problem. Please try again.");
  }
  const body = parseJson(answer) as
    | {
        choices?: {
          finish_reason?: string;
          message?: { content?: string | null; refusal?: string | null };
        }[];
      }
    | undefined;
  const choice = body?.choices?.[0];
  if (choice?.finish_reason === "content_filter" || choice?.message?.refusal)
    throw refused();
  if (choice?.finish_reason === "length") throw cutOff();
  return parseAnswer(schema, choice?.message?.content);
}

/**
 * Any OpenAI-compatible gateway (aicredits.in: https://aicredits.in/docs/api-reference), streamed. Strict
 * json_schema is only supported there for GPT models, so the schema goes in the prompt and the answer is
 * checked here.
 */
async function gateway<T extends z.ZodType>(
  system: string,
  messages: Turn[],
  schema: T,
  agent: boolean,
): Promise<z.infer<T>> {
  const model = env("BUILDER_MODEL");
  if (!model)
    throw new BuilderError(
      "Set BUILDER_MODEL to one of your provider's model names.",
    );
  const jsonSchema = JSON.stringify({
    ...z.toJSONSchema(schema),
    $schema: undefined,
  });
  let finish: string | undefined;
  let answer = "";
  try {
    const response = await fetch(
      `${env("BUILDER_BASE_URL")!.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${env("BUILDER_API_KEY")}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: agent ? AGENT_MAX_TOKENS.sarvam : MAX_TOKENS,
          stream: true,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: `${system}\n\nAnswer with one JSON object only that matches this JSON Schema:\n${jsonSchema}`,
            },
            ...messages,
          ],
        }),
        signal: AbortSignal.timeout(
          agent ? GENERATION_TIMEOUT_MS : GATEWAY_TIMEOUT_MS,
        ),
      },
    );
    if (!response.ok) {
      const body = await response.text();
      if (response.status === 401 || response.status === 403)
        throw new BuilderError(
          "The builder's API key was rejected. Check BUILDER_API_KEY.",
        );
      if (response.status === 402)
        throw new BuilderError(
          "The builder's credits have run out. Add credits with your provider, then try again.",
        );
      if (response.status === 429)
        throw new BuilderError(
          "The builder is busy right now. Please try again in a minute.",
        );
      console.error(
        "builder request failed",
        response.status,
        body.slice(0, 500),
      );
      throw new BuilderError(
        "The builder ran into a problem. Please try again.",
      );
    }
    // Server-sent events: "data: {json}" lines, then "data: [DONE]"; reasoning deltas are skipped.
    const decoder = new TextDecoder();
    let pending = "";
    const take = (line: string) => {
      if (!line.startsWith("data:") || line.includes("[DONE]")) return;
      const choice = (
        parseJson(line.slice(5)) as
          | {
              choices?: {
                finish_reason?: string | null;
                delta?: { content?: string | null };
              }[];
            }
          | undefined
      )?.choices?.[0];
      answer += choice?.delta?.content ?? "";
      finish = choice?.finish_reason ?? finish;
    };
    const reader = response.body!.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      pending += decoder.decode(r.value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop()!;
      lines.forEach(take);
    }
    take(pending + decoder.decode());
  } catch (error) {
    if (error instanceof BuilderError) throw error;
    if (error instanceof Error && error.name === "TimeoutError")
      throw tookTooLong();
    throw new BuilderError(
      "Couldn't reach the builder. Check the internet connection and try again.",
    );
  }
  if (finish === "content_filter") throw refused();
  if (finish === "length") throw cutOff();
  // Models often wrap the JSON in a fence or add words around it: take from the first { to the last }.
  const text = answer.replace(/```(?:json)?/g, "");
  const parsed = schema.safeParse(
    parseJson(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)),
  );
  if (!parsed.success) {
    console.error("builder answer wasn't usable", {
      finish,
      length: answer.length,
    });
    throw notUsable();
  }
  return parsed.data;
}

function parseAnswer<T extends z.ZodType>(
  schema: T,
  text: string | null | undefined,
): z.infer<T> {
  const parsed = schema.safeParse(parseJson(text));
  if (!parsed.success) {
    console.error(
      "builder answer didn't match the schema",
      parsed.error.message,
    );
    throw notUsable();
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

const refused = () =>
  new BuilderError(
    "The builder can't help with that request. Try describing it differently.",
  );
const cutOff = () =>
  new BuilderError("The builder's answer was cut off. Please try again.");
const notUsable = () =>
  new BuilderError("The builder's answer wasn't usable. Please try again.");
const tookTooLong = () =>
  new BuilderError("The builder took too long. Please try again.");

function toBuilderError(error: unknown) {
  if (error instanceof Anthropic.APIUserAbortError) return tookTooLong();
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
