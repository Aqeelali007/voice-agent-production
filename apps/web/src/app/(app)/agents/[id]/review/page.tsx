import { type AgentSpec, DEFAULT_SPEECH } from "@voice/agent-config";
import { PencilRulerIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Fragment, Suspense } from "react";
import { z } from "zod";

import { approveAgentAction } from "@/app/(app)/agents/actions";
import { ButtonLink } from "@/components/button-link";
import { ConfirmButton } from "@/components/confirm-button";
import { PageBody, PageHeader } from "@/components/page";
import { Section } from "@/components/section";
import { StatusBadge } from "@/components/status-badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { capabilities } from "@/lib/capabilities";
import { NODE_TYPE_LABELS } from "@/lib/flow/ops";
import { changesBetween } from "@/lib/versions";
import { agentTypeLabel, formatDateTime, LANGUAGE_NAMES } from "@/lib/format";
import { describeSpec, getAgent } from "@/server/agents/agents";
import {
  type ApprovalPart,
  live,
  phoneAgentProblem,
  reviewDraft,
} from "@/server/agents/approval";
import { requireOrg } from "@/server/tenancy";

// Everything the agent's draft will do, section by section, with a link to where each is edited, then what
// still keeps it from being approved, or the approval itself (src/server/agents/approval.ts).

export const metadata: Metadata = { title: "Review" };

const ESCALATIONS = {
  transfer: "transfer",
  callback: "arrange a call back",
  ticket: "open a ticket",
} as const;

export default function ReviewPage({
  params,
}: PageProps<"/agents/[id]/review">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading the review"
          className="m-4 h-96 max-w-3xl rounded-xl md:m-6"
        />
      }
    >
      <Review params={params} />
    </Suspense>
  );
}

export async function Review({
  params,
}: Pick<PageProps<"/agents/[id]/review">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const [found] = await Promise.all([getAgent(scope, parsed.data)]);
  if (!found) notFound();
  const [reviewed, phoneProblem] = await Promise.all([
    reviewDraft(scope, found),
    phoneAgentProblem(scope, parsed.data),
  ]);
  const { agent } = found;
  const base = `/agents/${agent.id}`;
  // Where each part is changed. The runtime's settings live in .env, so its problems say what to do.
  const edit: Record<ApprovalPart, { href: string; label: string } | null> = {
    design: null,
    flow: { href: `${base}/flow`, label: "Open the call flow" },
    voice: { href: `${base}/voice`, label: "Voice and languages" },
    knowledge: { href: "/knowledge", label: "Knowledge" },
    tools: { href: `${base}/tools`, label: "Tools" },
    runtime: null,
  };

  return (
    <>
      <PageHeader title={`${agent.name} · review`}>
        <StatusBadge status={agent.status} />
        <ButtonLink href={base} variant="outline" size="sm">
          Agent page
        </ButtonLink>
      </PageHeader>
      <PageBody>
        {!reviewed ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PencilRulerIcon />
              </EmptyMedia>
              <EmptyTitle>Not designed yet</EmptyTitle>
              <EmptyDescription>
                Generate the agent with the builder first, then review it here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ReviewSections
            agentId={agent.id}
            reviewed={reviewed}
            inUse={found.versions.find((v) => v.id === agent.deployedVersionId)}
            isLive={live(agent.status)}
            edit={edit}
            phoneProblem={phoneProblem}
          />
        )}
      </PageBody>
    </>
  );
}

function ReviewSections({
  agentId,
  reviewed: { version, spec, integrations, documents, problems, warnings },
  inUse,
  isLive,
  edit,
  phoneProblem,
}: {
  agentId: string;
  phoneProblem?: string; // who may approve an agent with a phone number (approval.ts)
  reviewed: NonNullable<Awaited<ReturnType<typeof reviewDraft>>>;
  inUse?: { id: string; number: number; spec: AgentSpec | null };
  isLive: boolean;
  edit: Record<ApprovalPart, { href: string; label: string } | null>;
}) {
  const { languages, personality } = spec;
  const { voice } = describeSpec(spec);
  const approved = version.state === "approved";
  const training = { href: `/agents/${agentId}/training`, label: "Training" };
  const inPrompt = spec.prompt ? "None besides its prompt" : undefined;
  const behaviour = [
    languages.auto_detect && "Detects the caller's language",
    languages.allow_switching && "Switches languages when the caller does",
    languages.keep_english_terms && "Keeps English words as they are",
  ].filter((b) => b !== false);
  const speech = spec.speech ?? DEFAULT_SPEECH;
  const delivery = [
    ...(speech.honorific ? [`Addresses callers as “${speech.honorific}”`] : []),
    ...speech.pronunciations.map((p) => `Says “${p.word}” as “${p.say_as}”`),
  ];
  const { can, cannot } = capabilities(spec, { integrations, documents });
  const outcome = Object.keys(
    (spec.outcome_schema.properties as object | undefined) ?? {},
  );

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <p className="text-muted-foreground">
        Version {version.number}.{" "}
        {approved
          ? "It's approved, so it can't change."
          : isLive
            ? "Approving freezes it, so it can't change afterwards, and puts it in use: new calls use it, and calls in progress finish on the version they started with."
            : "Approving freezes it: every call runs exactly this, and it can't change afterwards. The agent is then set up offline; it takes calls only once you switch it on."}
      </p>

      {inUse?.spec && inUse.id !== version.id && (
        <Section
          title={`Changes from version ${inUse.number}`}
          description="The version in use, which calls run until this one is approved."
        >
          <List
            items={changesBetween(inUse.spec, spec)}
            empty="None: it's the same as the version in use."
          />
        </Section>
      )}

      <Section
        title="What it can and cannot do"
        description="Read from this version's configuration and what's connected now."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-1">
            <h3 className="font-medium">It can</h3>
            <List items={can} />
          </div>
          <div className="grid content-start gap-1">
            <h3 className="font-medium">It can&apos;t</h3>
            <List items={cannot} empty="Nothing found." />
          </div>
        </div>
      </Section>

      <Section
        title="Agent"
        description={
          spec.prompt
            ? "A summary of who it is and what it's for. On calls it follows its prompt instead."
            : "Who it is and what it's for."
        }
      >
        <Details
          rows={[
            ["Name", spec.agent.name],
            ["Type", agentTypeLabel(spec.agent.type)],
            ["Purpose", spec.agent.purpose],
            ["Objectives", <List key="o" items={spec.objectives} />],
            [
              "Personality",
              [personality.tone, personality.style, personality.formality]
                .filter(Boolean)
                .join(", "),
            ],
          ]}
        />
        <EditLink to={edit.design} />
      </Section>

      {spec.prompt && (
        <Section
          title="Prompt"
          description="The exact text it follows on calls, along with its call flow."
        >
          <p className="min-w-0 wrap-break-word whitespace-pre-wrap">
            {spec.prompt}
          </p>
          <EditLink to={training} />
        </Section>
      )}

      <Section
        title="Languages and voice"
        description="How it speaks to callers."
      >
        <Details
          rows={[
            ["Main language", LANGUAGE_NAMES[languages.primary]],
            [
              "Other languages",
              languages.secondary.map((l) => LANGUAGE_NAMES[l]).join(", ") ||
                "None",
            ],
            [
              "Languages",
              <List
                key="b"
                items={behaviour}
                empty="Stays in the main language"
              />,
            ],
            ["Voice", voice],
            [
              "Settings",
              [
                `speed ${spec.voice.speed}`,
                spec.voice.pitch !== undefined && `pitch ${spec.voice.pitch}`,
                spec.voice.expressiveness !== undefined &&
                  `expressiveness ${spec.voice.expressiveness}`,
              ]
                .filter(Boolean)
                .join(", "),
            ],
            [
              "Speech delivery",
              <List
                key="s"
                items={delivery}
                empty="No form of address or pronunciations"
              />,
            ],
          ]}
        />
        <EditLink to={edit.voice} />
      </Section>

      <Section
        title="Call flow"
        description={`${spec.workflow.nodes.length} steps and ${spec.workflow.edges.length} connections.`}
      >
        <ol className="list-decimal pl-5">
          {spec.workflow.nodes.map((node) => (
            <li key={node.id}>
              {node.name}{" "}
              <span className="text-muted-foreground">
                · {NODE_TYPE_LABELS[node.type]}
              </span>
            </li>
          ))}
        </ol>
        <EditLink to={edit.flow} />
      </Section>

      <Section
        title="Knowledge"
        description="Documents it answers from, besides its design."
      >
        <List
          items={spec.knowledge_sources.map(({ document_id }) => {
            const doc = documents.find((d) => d.id === document_id);
            return doc
              ? `${doc.fileName}${doc.status === "ready" ? "" : ` (${doc.status})`}`
              : "A deleted document";
          })}
          empty="No documents."
        />
        <EditLink to={edit.knowledge} />
      </Section>

      <Section
        title="Tools"
        description="What it can look up or do in your systems during a call."
      >
        <List
          items={spec.tools.map((tool) => {
            const to = integrations.find((i) => i.id === tool.integration_id);
            return `${tool.name}: ${to ? `calls ${to.name}` : "not connected"}`;
          })}
          empty="No tools."
        />
        <EditLink to={edit.tools} />
      </Section>

      <Section
        title="Rules"
        description={
          spec.prompt
            ? "Any rules added to the ones in its prompt, and what happens after the call."
            : "What it must never do, when it hands over, and what happens after the call."
        }
      >
        <Details
          rows={[
            [
              "Guardrails",
              <List key="g" items={spec.guardrails} empty={inPrompt} />,
            ],
            [
              "Escalation",
              <List
                key="e"
                items={spec.escalation_rules.map(
                  (r) =>
                    `${r.when}: ${ESCALATIONS[r.action]}${r.target ? ` to ${r.target}` : ""}`,
                )}
                empty={inPrompt}
              />,
            ],
            [
              "After the call",
              <List
                key="p"
                items={spec.post_call_actions.map((a) => a.description)}
              />,
            ],
            ["Outcome recorded", outcome.join(", ") || "Nothing"],
          ]}
        />
      </Section>

      <Section
        title="Approve"
        description="An approved version is what every call runs."
      >
        {!approved && warnings.length > 0 && (
          <div className="mb-4 flex flex-col gap-2">
            <p>Heads up: these don&apos;t stop approval.</p>
            <ul className="flex flex-col gap-2">
              {warnings.map((w, i) => (
                <li key={i} className="flex flex-wrap items-center gap-x-3">
                  <span>{w.text}</span>
                  {edit[w.part] && (
                    <ButtonLink
                      href={edit[w.part]!.href}
                      variant="link"
                      size="sm"
                      className="h-auto px-0"
                    >
                      {edit[w.part]!.label}
                    </ButtonLink>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {approved ? (
          <p>Approved {formatDateTime(version.approvedAt!)}.</p>
        ) : problems.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p>Before it can be approved:</p>
            <ul className="flex flex-col gap-2">
              {problems.map((p, i) => (
                <li key={i} className="flex flex-wrap items-center gap-x-3">
                  <span>{p.text}</span>
                  {edit[p.part] && (
                    <ButtonLink
                      href={edit[p.part]!.href}
                      variant="link"
                      size="sm"
                      className="h-auto px-0"
                    >
                      {edit[p.part]!.label}
                    </ButtonLink>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p>
              Every part checks out. Approving also asks the voice runtime to
              confirm it can run this version.
            </p>
            {phoneProblem && (
              <p role="note" id="approve-blocked">
                {phoneProblem}
              </p>
            )}
            <ConfirmButton
              variant="default"
              disabled={Boolean(phoneProblem)}
              label={`Approve version ${version.number}…`}
              warning={`Approve version ${version.number} of “${spec.agent.name}”? It can't change after this. ${isLive ? "New calls use it from now on." : "The agent is set up offline and takes no calls until you switch it on."}`}
              confirmLabel="Approve"
              pendingLabel="Approving…"
              action={approveAgentAction.bind(null, agentId)}
            />
          </div>
        )}
      </Section>
    </div>
  );
}

function Details({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
      {rows.map(([term, detail]) => (
        <Fragment key={term}>
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="min-w-0">{detail}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function List({ items, empty = "None" }: { items: string[]; empty?: string }) {
  if (items.length === 0) return <p>{empty}</p>;
  return (
    <ul className="list-disc pl-5 wrap-break-word">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

function EditLink({ to }: { to: { href: string; label: string } | null }) {
  return (
    to && (
      <ButtonLink href={to.href} variant="outline" size="sm" className="w-fit">
        {to.label}
      </ButtonLink>
    )
  );
}
