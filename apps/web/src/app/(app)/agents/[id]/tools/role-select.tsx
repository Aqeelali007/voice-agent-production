"use client";

import type { ToolRole } from "@voice/agent-config";
import { useState, useTransition } from "react";

import {
  setToolGuidanceAction,
  setToolRoleAction,
} from "@/app/(app)/agents/[id]/tools/actions";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

const OPTIONS: [ToolRole, string][] = [
  ["request", "When the caller asks"],
  ["offer", "Offer after helping"],
  ["record", "Automatically after the call"],
];
const CUSTOM = "custom";

/** "When should the agent use this?" for one action; saves into the draft as soon as it changes. */
export function RoleSelect({
  agentId,
  toolId,
  role,
  isDefault,
  disabled,
  customText,
  allowCustom,
}: {
  agentId: string;
  toolId: string;
  role: ToolRole;
  isDefault: boolean;
  disabled?: boolean;
  customText?: string; // the owner's own words, when saved
  allowCustom?: boolean; // offers "In my own words…" (connected service actions)
}) {
  const [value, setValue] = useState<string>(
    customText !== undefined ? CUSTOM : role,
  );
  const [text, setText] = useState(customText ?? "");
  const [usual, setUsual] = useState(isDefault);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(customText !== undefined);
  const [pending, start] = useTransition();
  const id = `role-${toolId}`;
  return (
    <div className="flex flex-col gap-2 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id}>When should the agent use this?</label>
        <NativeSelect
          id={id}
          value={value}
          disabled={disabled || pending}
          onChange={(e) => {
            const next = e.target.value;
            const before = value;
            setValue(next);
            if (next === CUSTOM) {
              setSaved(false); // the text box opens; nothing is saved until it is
              return;
            }
            start(async () => {
              const outcome = await setToolRoleAction(agentId, toolId, next);
              if (outcome.error) {
                setValue(before);
                setError(outcome.error);
              } else {
                setUsual(false);
                setSaved(false);
                setText("");
                setError(undefined);
              }
            });
          }}
        >
          {OPTIONS.map(([v, label]) => (
            <NativeSelectOption key={v} value={v}>
              {label}
            </NativeSelectOption>
          ))}
          {allowCustom && (
            <NativeSelectOption value={CUSTOM}>
              In my own words…
            </NativeSelectOption>
          )}
        </NativeSelect>
        {usual && value !== CUSTOM && <span>Usual choice</span>}
        {error && (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )}
      </div>
      {value === CUSTOM && (
        <div className="flex flex-col gap-1.5">
          <Textarea
            aria-label="When the agent should use this action"
            value={text}
            maxLength={300}
            disabled={disabled || pending}
            placeholder="Only after the caller agrees to a site visit"
            onChange={(e) => {
              setText(e.target.value);
              setSaved(false);
            }}
          />
          <p>
            The agent follows this during the call. Bookings and other changes
            still need the caller&apos;s yes.
          </p>
          <div>
            <Button
              type="button"
              size="sm"
              disabled={disabled || pending || saved}
              onClick={() =>
                start(async () => {
                  const outcome = await setToolGuidanceAction(
                    agentId,
                    toolId,
                    text,
                  );
                  if (outcome.error) setError(outcome.error);
                  else {
                    setError(undefined);
                    setUsual(false);
                    setSaved(true);
                  }
                })
              }
            >
              {saved ? "Saved" : "Save"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
