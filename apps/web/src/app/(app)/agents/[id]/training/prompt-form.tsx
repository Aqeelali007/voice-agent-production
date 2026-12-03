"use client";

import { useEffect, useState, useTransition } from "react";

import { saveAgentPromptAction } from "@/app/(app)/agents/[id]/training/actions";
import { NewerVersion } from "@/app/(app)/agents/[id]/training/newer-version";
import { needsRefresh } from "@/app/(app)/agents/new/request-error";
import { PromptEditor } from "@/components/prompt-editor";
import { Button } from "@/components/ui/button";
import { useConfirmLeave } from "@/hooks/use-confirm-leave";
import { promptProblem } from "@/lib/creation";

/** The agent's prompt, saved into its draft. A newer one saved somewhere else is never replaced without asking. */
export function PromptForm({
  agentId,
  prompt,
}: {
  agentId: string;
  prompt: string;
}) {
  const [saved, setSaved] = useState(prompt); // the saved prompt that the text was edited from
  const [text, setText] = useState(prompt);
  const [newer, setNewer] = useState<string | null>(null); // saved somewhere else since then
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [saving, startSaving] = useTransition();
  const dirty = text.trim() !== saved;
  // Changed elsewhere: shown unless there are edits here. If there are, saving them finds out and asks.
  const [shown, setShown] = useState(prompt);
  if (shown !== prompt && !saving) {
    setShown(prompt);
    if (!dirty) {
      setSaved(prompt);
      setText(prompt);
    }
  }

  useConfirmLeave(dirty);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = () =>
    startSaving(async () => {
      let outcome: Awaited<ReturnType<typeof saveAgentPromptAction>>;
      try {
        outcome = await saveAgentPromptAction(agentId, text, saved);
      } catch (error) {
        setMessage({
          text:
            needsRefresh(error) ??
            "Couldn't reach the server, so this may not be saved. Your text is still here: save it again.",
          error: true,
        });
        return;
      }
      if (outcome.newer !== undefined) setNewer(outcome.newer);
      if (outcome.error || outcome.prompt === undefined) {
        setMessage({
          text: outcome.error ?? "Not saved. Please try again.",
          error: true,
        });
        return;
      }
      setSaved(outcome.prompt);
      setMessage({
        text: outcome.problems
          ? `Saved · the call flow still has ${outcome.problems} to fix`
          : "Saved",
      });
    });

  /** Settles which prompt to go on from. Keeping this one still needs Save. */
  const choose = (choice: "saved" | "mine", current: string) => {
    if (choice === "saved") setText(current);
    setSaved(current);
    setNewer(null);
    setMessage(undefined);
  };

  return (
    <div className="grid min-w-0 gap-4">
      {newer !== null && (
        <NewerVersion
          what="The saved prompt"
          onKeep={() => choose("mine", newer)}
          onUse={() => choose("saved", newer)}
        >
          {newer}
        </NewerVersion>
      )}
      <PromptEditor
        value={text}
        onChange={(value) => {
          setText(value);
          setMessage(undefined);
        }}
        disabled={false}
        status={message?.text ?? (dirty ? "Unsaved changes" : "")}
        failed={message?.error}
      >
        <Button
          onClick={save}
          disabled={
            saving || !dirty || newer !== null || promptProblem(text) !== null
          }
        >
          {saving ? "Saving…" : "Save prompt"}
        </Button>
      </PromptEditor>
    </div>
  );
}
