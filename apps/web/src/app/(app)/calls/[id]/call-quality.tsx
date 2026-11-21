import { Section } from "@/components/section";
import {
  CHECKS,
  FOLLOW_UPS_LABEL,
  type Measured,
  RUBRIC,
  type RubricVerdict,
  type Verdict,
  VERDICTS,
} from "@/lib/quality";
import { cn } from "@/lib/utils";

// A call's quality (lib/quality.ts): what was measured from its record, and apart from it, the AI's verdicts.
// No overall score.

const DOT: Record<Verdict, string> = {
  pass: "bg-primary",
  fail: "bg-destructive",
  not_applicable: "border border-muted-foreground",
};

export function CallQuality({
  measured,
  judged,
  judgedNote,
  followUps,
}: {
  measured: Measured[];
  judged: RubricVerdict[] | null; // null: no verdicts to show, `judgedNote` says why
  judgedNote: string;
  followUps: { verdict: Verdict; evidence: string } | null; // followUpCheck(); null: not checked yet
}) {
  return (
    <Section
      title="Call quality"
      description="Checks of this call, one by one. Measured checks come from what the call recorded; the AI's verdicts are its judgement of the transcript and can be wrong."
    >
      <div className="grid gap-3">
        <h3 className="font-medium">Measured from the call</h3>
        <ul className="grid gap-2">
          {measured.map((m) => (
            <Item
              key={m.check}
              label={CHECKS[m.check]}
              verdict={m.verdict}
              detail={m.evidence}
            />
          ))}
        </ul>
      </div>
      <div className="grid gap-3">
        <h3 className="font-medium">Judged by AI</h3>
        {judged?.length ? (
          <ul className="grid gap-2">
            {judged.map((j) => (
              <Item
                key={j.item}
                label={RUBRIC[j.item].label}
                verdict={j.verdict}
                detail={j.evidence ? `“${j.evidence}”` : "No quote given."}
              />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">{judgedNote}</p>
        )}
        <ul className="grid gap-2">
          <Item
            label={`${FOLLOW_UPS_LABEL} (promises found by AI, status marked by your team)`}
            verdict={followUps?.verdict ?? null}
            detail={followUps?.evidence ?? ""}
          />
        </ul>
      </div>
    </Section>
  );
}

function Item({
  label,
  verdict,
  detail,
}: {
  label: string;
  verdict: Verdict | null; // null: not checked yet
  detail: string;
}) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium">
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full",
            verdict ? DOT[verdict] : "bg-muted-foreground/60",
          )}
        />
        {verdict ? VERDICTS[verdict] : "Not checked yet"}
      </span>
      <span className="font-medium">{label}</span>
      <span className="min-w-0 wrap-break-word text-muted-foreground">
        {detail}
      </span>
    </li>
  );
}
