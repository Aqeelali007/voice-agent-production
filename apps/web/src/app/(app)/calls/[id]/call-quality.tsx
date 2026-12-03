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
      <div className="grid min-w-0 gap-5">
        <section
          aria-label="Measured call quality"
          className="grid min-w-0 gap-3"
        >
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Measured from the call
          </h3>
          <ul className="grid min-w-0 gap-2">
            {measured.map((m) => (
              <Item
                key={m.check}
                label={CHECKS[m.check]}
                verdict={m.verdict}
                detail={m.evidence}
              />
            ))}
          </ul>
        </section>
        <section aria-label="AI call quality" className="grid min-w-0 gap-3">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Judged by AI
          </h3>
          {judged?.length ? (
            <ul className="grid min-w-0 gap-2">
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
            <p className="rounded-lg border bg-muted/20 px-3 py-2 text-sm leading-5 text-muted-foreground">
              {judgedNote}
            </p>
          )}
          <ul className="grid min-w-0 gap-2">
            <Item
              label={`${FOLLOW_UPS_LABEL} (promises found by AI, status marked by your team)`}
              verdict={followUps?.verdict ?? null}
              detail={followUps?.evidence ?? ""}
            />
          </ul>
        </section>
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
    <li className="grid min-w-0 grid-cols-1 gap-2 rounded-lg border bg-muted/10 px-3 py-2.5 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:items-start">
      <span className="inline-flex h-6 w-fit shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs font-medium">
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full",
            verdict ? DOT[verdict] : "bg-muted-foreground/60",
          )}
        />
        {verdict ? VERDICTS[verdict] : "Not checked yet"}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        <p className="mt-0.5 min-w-0 text-xs leading-5 wrap-break-word text-muted-foreground">
          {detail}
        </p>
      </div>
    </li>
  );
}
