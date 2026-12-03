import { and, cosineDistance, eq, inArray } from "drizzle-orm";

import {
  agentVersions,
  documents,
  integrationExecutions,
  knowledgeChunks,
} from "@/db/schema";
import { env } from "@/env";
import {
  confirmed,
  type Confirmation,
  propose,
} from "@/server/integrations/confirmation";
import { executeTool } from "@/server/integrations/integrations";
import { usableFacts } from "@/server/knowledge/facts";
import { type Session, scopeOf } from "@/server/runtime/session";
import { withOrg } from "@/server/tenancy";

// What the voice runtime may ask for during a call, always inside the session's own organization and
// agent version: the spec, the business facts, knowledge passages and tool runs.

const EMBEDDING_DIMENSIONS = 768; // knowledge_chunks.embedding, made by the knowledge worker
const RESULT_CHARS = 4000; // what a tool result may add to the call's context

async function versionSpec(session: Session) {
  const [row] = await withOrg(session.org, (tx) =>
    tx
      .select({ spec: agentVersions.spec })
      .from(agentVersions)
      .where(
        and(
          eq(agentVersions.id, session.version),
          eq(agentVersions.agentId, session.agent),
        ),
      ),
  );
  return row?.spec ?? undefined;
}

/** The spec the call runs, and the usable facts from the agent's own documents. */
export async function sessionSpec(session: Session) {
  const spec = await versionSpec(session);
  if (!spec) return undefined;
  const sources = new Set(spec.knowledge_sources.map((s) => s.document_id));
  const facts = (await usableFacts(scopeOf(session)))
    .filter((f) => sources.has(f.documentId))
    .map(({ kind, subject, value }) => ({ kind, subject, value }));
  return { spec, facts };
}

/** The passages of the agent's documents closest to the question (written in English). */
export async function searchKnowledge(
  session: Session,
  query: string,
  limit = 4,
): Promise<
  | { passages: { text: string; document: string; page: number | null }[] }
  | { error: string }
> {
  const spec = await versionSpec(session);
  const sources = spec?.knowledge_sources.map((s) => s.document_id) ?? [];
  if (sources.length === 0) return { passages: [] };
  const vector = await embedQuery(query);
  if (!vector) return { error: "Knowledge search isn't available right now." };
  const passages = await withOrg(session.org, (tx) =>
    tx
      .select({
        text: knowledgeChunks.text,
        document: documents.fileName,
        page: knowledgeChunks.page,
      })
      .from(knowledgeChunks)
      .innerJoin(documents, eq(documents.id, knowledgeChunks.documentId))
      .where(
        and(
          inArray(knowledgeChunks.documentId, sources),
          eq(documents.status, "ready"),
        ),
      )
      .orderBy(cosineDistance(knowledgeChunks.embedding, vector))
      .limit(limit),
  );
  return { passages };
}

/** Ollama embeds the question the way the worker embedded the passages (nomic-embed-text). */
async function embedQuery(query: string) {
  const response = await fetch(
    `${env("OLLAMA_URL") ?? "http://localhost:11434"}/v1/embeddings`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: env("EMBEDDING_MODEL") ?? "nomic-embed-text",
        input: `search_query: ${query}`, // the worker's passages carry "search_document: "
      }),
      signal: AbortSignal.timeout(10_000),
    },
  ).catch(() => undefined);
  if (!response?.ok) return undefined;
  const body = (await response.json()) as { data?: { embedding: number[] }[] };
  const vector = body.data?.[0]?.embedding;
  return vector?.length === EMBEDDING_DIMENSIONS ? vector : undefined;
}

/**
 * A short, safe reason for a failed run (`slot_unavailable`), read from the execution record the executor
 * wrote: only a Google Calendar code, lowercase words and underscores, never the provider's message.
 */
async function failureCode(session: Session, executionId?: string) {
  if (!executionId) return undefined;
  const [row] = await withOrg(session.org, (tx) =>
    tx
      .select({ code: integrationExecutions.diagnosticCode })
      .from(integrationExecutions)
      .where(eq(integrationExecutions.id, executionId))
      .limit(1),
  );
  const match = /^google_calendar_([a-z_]{1,60})$/.exec(row?.code ?? "");
  return match?.[1];
}

/** Runs one of the spec's tools through its integration; the credentials stay here. */
export async function runTool(
  session: Session,
  toolId: string,
  input: Record<string, unknown>,
  attemptKey: string,
  proposalId?: string, // given only with the voice runtime's caller_confirmed flag
) {
  const tool = (await versionSpec(session))?.tools.find((t) => t.id === toolId);
  if (!tool) return { ok: false, error: "The agent has no such tool." };
  let confirmation: Confirmation | undefined;
  if (tool.confirmation_mode === "caller_confirmation") {
    confirmation = confirmed(session, tool, input, proposalId);
    if (!confirmation) return propose(session, tool, input);
  }
  const result = await executeTool(
    scopeOf(session),
    tool,
    input,
    session,
    attemptKey,
    confirmation,
  );
  const text =
    typeof result.body === "string" ? result.body : JSON.stringify(result.body);
  const code = result.ok
    ? undefined
    : await failureCode(session, result.executionId);
  return {
    ok: result.ok,
    execution_id: result.executionId,
    code, // undefined (left out of the JSON) unless a Calendar failure has one
    retryable: result.retryable,
    status: result.status,
    error: result.error,
    result:
      text && text.length > RESULT_CHARS
        ? `${text.slice(0, RESULT_CHARS)}…`
        : text,
  };
}
