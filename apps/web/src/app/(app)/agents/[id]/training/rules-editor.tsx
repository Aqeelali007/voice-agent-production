"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";

import { saveRulesAction } from "@/app/(app)/agents/[id]/training/actions";
import { NewerVersion } from "@/app/(app)/agents/[id]/training/newer-version";
import { needsRefresh } from "@/app/(app)/agents/new/request-error";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useConfirmLeave } from "@/hooks/use-confirm-leave";
import { cleanRules, LONGEST_RULE, MOST_RULES } from "@/lib/rules";
import { same } from "@/lib/versions";

const PLACEHOLDER =
  "Never promise a delivery time the order system didn't confirm.";

/**
 * The agent's rules, one text box each, saved into its draft by one action. Newer ones saved somewhere else are
 * never replaced without asking.
 */
export function RulesEditor({
  agentId,
  rules,
}: {
  agentId: string;
  rules: string[];
}) {
  const [saved, setSaved] = useState(rules); // the saved rules that these were edited from
  // With no rules yet, one empty box to start writing in.
  const [rows, setRows] = useState(rules.length ? rules : [""]);
  const [newer, setNewer] = useState<string[] | null>(null); // saved somewhere else since then
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [saving, startSaving] = useTransition();
  const add = useRef<HTMLButtonElement>(null);
  const dirty = !same(cleanRules(rows), saved);
  // Rules changed elsewhere (such as by an approved improvement on this page): shown unless there are edits
  // here. If there are, saving them finds out and asks.
  const [shown, setShown] = useState(rules);
  if (!same(shown, rules) && !saving) {
    setShown(rules);
    if (!dirty) {
      setSaved(rules);
      setRows(rules.length ? rules : [""]);
    }
  }
  const full = rows.length >= MOST_RULES;

  useConfirmLeave(dirty);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const change = (next: string[]) => {
    setRows(next);
    setMessage(undefined);
  };

  const remove = (i: number) => {
    flushSync(() => change(rows.filter((_, j) => j !== i)));
    // The row that took its place, else the one above, else Add.
    const next = Math.min(i, rows.length - 2);
    (next >= 0
      ? document.getElementById(`rule-${next}`)
      : add.current
    )?.focus();
  };

  const save = () => {
    const sent = rows;
    startSaving(async () => {
      let outcome: Awaited<ReturnType<typeof saveRulesAction>>;
      try {
        outcome = await saveRulesAction(agentId, sent, saved);
      } catch (error) {
        setMessage({
          text:
            needsRefresh(error) ??
            "Couldn't reach the server, so these may not be saved. Your rules are still here: save them again.",
          error: true,
        });
        return;
      }
      if (outcome.newer) setNewer(outcome.newer);
      if (outcome.error || !outcome.rules) {
        setMessage({
          text: outcome.error ?? "Not saved. Please try again.",
          error: true,
        });
        return;
      }
      const stored = outcome.rules;
      setSaved(stored);
      // Empty rows go, unless the rules were edited again while saving.
      setRows((current) =>
        current === sent ? (stored.length ? stored : [""]) : current,
      );
      setMessage({
        text: outcome.problems
          ? `Saved · the call flow still has ${outcome.problems} to fix`
          : "Saved",
      });
    });
  };

  /** Settles which rules to go on from. Keeping these still needs Save. */
  const choose = (choice: "saved" | "mine", current: string[]) => {
    if (choice === "saved") setRows(current.length ? current : [""]);
    setSaved(current);
    setNewer(null);
    setMessage(undefined);
  };

  return (
    <div className="grid min-w-0 gap-4">
      {newer && (
        <NewerVersion
          what="The saved rules"
          onKeep={() => choose("mine", newer)}
          onUse={() => choose("saved", newer)}
        >
          {newer.length === 0 ? (
            "No rules"
          ) : (
            <ol className="list-decimal pl-5">
              {newer.map((rule, i) => (
                <li key={i}>{rule}</li>
              ))}
            </ol>
          )}
        </NewerVersion>
      )}
      <ul className="grid min-w-0 gap-4">
        {rows.map((rule, i) => (
          <li key={i} className="grid min-w-0 gap-2">
            <Label htmlFor={`rule-${i}`}>Rule {i + 1}</Label>
            <div className="flex min-w-0 items-start gap-2">
              <Textarea
                id={`rule-${i}`}
                className="min-w-0 flex-1"
                maxLength={LONGEST_RULE}
                placeholder={PLACEHOLDER}
                value={rule}
                onChange={(e) =>
                  change(rows.map((row, j) => (j === i ? e.target.value : row)))
                }
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove rule ${i + 1}`}
                onClick={() => remove(i)}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          ref={add}
          variant="outline"
          size="sm"
          disabled={full}
          onClick={() => {
            // Into the new row, and off Add before the last row disables it.
            flushSync(() => change([...rows, ""]));
            document.getElementById(`rule-${rows.length}`)?.focus();
          }}
        >
          <PlusIcon aria-hidden />
          Add rule
        </Button>
        {full && (
          <p className="text-muted-foreground">
            That&apos;s the most: {MOST_RULES}.
          </p>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-3 border-t pt-4">
        <Button onClick={save} disabled={saving || !dirty || newer !== null}>
          {saving ? "Saving…" : "Save rules"}
        </Button>
        <p
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={
            message?.error
              ? "min-w-0 flex-1 wrap-break-word text-destructive"
              : "min-w-0 flex-1 wrap-break-word text-muted-foreground"
          }
        >
          {message?.text ?? (dirty ? "Unsaved changes" : "")}
        </p>
      </div>
    </div>
  );
}
