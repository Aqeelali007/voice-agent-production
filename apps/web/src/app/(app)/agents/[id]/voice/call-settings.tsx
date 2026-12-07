"use client";

import {
  type CallLimit,
  type Conversation,
  type Handoff,
  WEEKDAYS,
} from "@voice/agent-config";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useRef } from "react";
import { flushSync } from "react-dom";

import { Choice } from "@/components/choice";
import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { Section } from "@/components/section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

// How calls are handled: the time limit and human handoff, saved with the voice (server/agents/voice.ts, which
// checks them again). Both are enforced by the voice runtime, never in the browser.

export const DEFAULT_LIMIT: CallLimit = { max_seconds: 600, warn_seconds: 60 };

const DAY_NAMES: Record<(typeof WEEKDAYS)[number], string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};
const FALLBACKS: Record<Handoff["fallback"], string> = {
  callback: "Offer a call back",
  message: "Take a message",
  end: "Apologise; nothing else offered",
};
type Hours = Handoff["hours"][number];
export const MOST_HOURS = 14;

export const applyFallback = (
  handoff: Handoff,
  fallback: Handoff["fallback"],
): Handoff => ({
  ...handoff,
  fallback,
  ...(fallback === "callback" && { callback_allowed: true }),
});

export const applyCallbackAllowed = (
  handoff: Handoff,
  callbackAllowed: boolean,
): Handoff => ({
  ...handoff,
  callback_allowed: callbackAllowed,
  ...(!callbackAllowed &&
    handoff.fallback === "callback" && { fallback: "message" }),
});

export function ConversationSection({
  conversation,
  onChange,
}: {
  conversation: Conversation;
  onChange: (conversation: Conversation) => void;
}) {
  return (
    <Section
      title="Conversation"
      description="How freely the agent talks; the voice service follows these on every call."
    >
      <Choice
        id="flexible-conversation"
        checked={conversation.mode === "open"}
        onChange={(on) =>
          onChange({ ...conversation, mode: on ? "open" : "guided" })
        }
        label="Flexible conversation (beta)"
        description="Callers can ask questions or change what they want at any point; bookings and other changes still need their clear yes."
      />
      <Choice
        id="end-uninterested"
        checked={conversation.end_uninterested}
        onChange={(end_uninterested) =>
          onChange({ ...conversation, end_uninterested })
        }
        label="End calls with no interest"
        description="Hang up politely when the caller isn't interested, to save credits. Turn off if the agent should offer your other services first."
      />
    </Section>
  );
}

/** A whole number from a number input; NaN while it's empty, which the server refuses. */
const whole = (value: string) =>
  value === "" ? Number.NaN : Math.round(Number(value));

export function CallLimitSection({
  limit,
  onChange,
}: {
  limit: CallLimit | null;
  onChange: (limit: CallLimit | null) => void;
}) {
  return (
    <Section
      title="Call length"
      description="Calls are timed by the voice service, so the limit holds even if the caller's browser closes."
    >
      <Choice
        id="call-limit"
        checked={limit !== null}
        onChange={(on) => onChange(on ? DEFAULT_LIMIT : null)}
        label="Limit how long a call can last"
        description="At the limit the agent says goodbye and the call ends."
      />
      {limit && (
        <div className="grid min-w-0 grid-cols-1 gap-5 pl-0 sm:grid-cols-2 sm:pl-6">
          <FormField
            id="call-limit-minutes"
            label="Longest call (minutes)"
            description={
              limit.max_seconds % 60
                ? `Now ${limit.max_seconds} seconds; a new value is in whole minutes, 1 to 120.`
                : "From 1 to 120."
            }
          >
            {(control) => (
              <Input
                {...control}
                type="number"
                min={1}
                max={120}
                value={
                  Number.isNaN(limit.max_seconds) ? "" : limit.max_seconds / 60
                }
                onChange={(e) =>
                  onChange({
                    ...limit,
                    max_seconds: whole(e.target.value) * 60,
                  })
                }
              />
            )}
          </FormField>
          <FormField
            id="call-limit-warning"
            label="Warn the caller before the end (seconds)"
            description="0 for no warning; at most 600."
          >
            {(control) => (
              <Input
                {...control}
                type="number"
                min={0}
                max={600}
                value={
                  Number.isNaN(limit.warn_seconds) ? "" : limit.warn_seconds
                }
                onChange={(e) =>
                  onChange({ ...limit, warn_seconds: whole(e.target.value) })
                }
              />
            )}
          </FormField>
        </div>
      )}
    </Section>
  );
}

export function HandoffSection({
  handoff,
  timeZones,
  onChange,
}: {
  handoff: Handoff;
  timeZones: readonly string[]; // the server's list (TIME_ZONES), which is what it accepts
  onChange: (handoff: Handoff) => void;
}) {
  const addHours = useRef<HTMLButtonElement>(null);
  const change = (part: Partial<Handoff>) => onChange({ ...handoff, ...part });
  const changeHours = (i: number, part: Partial<Hours>) =>
    change({
      hours: handoff.hours.map((row, j) =>
        j === i ? { ...row, ...part } : row,
      ),
    });

  return (
    <Section
      title="Human handoff"
      description="Whether callers can reach a person. When it's off, the agent never offers one and says no one is available."
    >
      <Choice
        id="handoff"
        checked={handoff.enabled}
        onChange={(enabled) => change({ enabled })}
        label="Offer callers a person"
        description="When they ask, stay unhappy, need an approval, or the agent can't help."
      />
      <div className="flex min-w-0 flex-wrap gap-5">
        <div className="grid min-w-0 w-full grid-cols-1 gap-5 sm:grid-cols-2">
          <FormField
            id="handoff-team"
            label="Team or department"
            description="Optional: how the agent names who takes over, e.g. “our billing team”."
          >
            {(control) => (
              <Input
                {...control}
                maxLength={80}
                value={handoff.team ?? ""}
                onChange={(e) => change({ team: e.target.value })}
              />
            )}
          </FormField>
          <FormField
            id="handoff-destination"
            label="Transfer to"
            description="The number calls are put through to; never read to callers. Transfers need a phone line, which isn't connected yet: until it is, the caller is told the transfer didn't work and offered the fallback."
          >
            {(control) => (
              <Input
                {...control}
                maxLength={200}
                inputMode="tel"
                value={handoff.destination ?? ""}
                onChange={(e) => change({ destination: e.target.value })}
              />
            )}
          </FormField>
        </div>
      </div>

      <fieldset
        className="grid min-w-0 grid-cols-1 gap-3"
        aria-describedby="handoff-hours-description"
      >
        <legend className="mb-1 font-medium">
          When someone can take calls
        </legend>
        <p id="handoff-hours-description" className="text-muted-foreground">
          None: any time. Hours that close after midnight end the next day.
        </p>
        {handoff.hours.length > 0 && (
          <ul className="grid min-w-0 grid-cols-1 gap-4">
            {handoff.hours.map((row, i) => (
              <li
                key={i}
                className="grid min-w-0 grid-cols-1 gap-2 rounded-lg border p-3"
              >
                <fieldset className="flex min-w-0 flex-wrap gap-x-4 gap-y-2">
                  <legend className="sr-only">Days, hours {i + 1}</legend>
                  {WEEKDAYS.map((day) => (
                    <label key={day} className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        className="accent-primary"
                        checked={row.days.includes(day)}
                        onChange={(e) =>
                          changeHours(i, {
                            days: e.target.checked
                              ? WEEKDAYS.filter(
                                  (d) => d === day || row.days.includes(d),
                                )
                              : row.days.filter((d) => d !== day),
                          })
                        }
                      />
                      {DAY_NAMES[day]}
                    </label>
                  ))}
                </fieldset>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="grid gap-1">
                    <span className="text-muted-foreground">
                      Opens<span className="sr-only">, hours {i + 1}</span>
                    </span>
                    <Input
                      type="time"
                      value={row.opens}
                      onChange={(e) =>
                        changeHours(i, { opens: e.target.value })
                      }
                    />
                  </label>
                  <label className="grid gap-1">
                    <span className="text-muted-foreground">
                      Closes<span className="sr-only">, hours {i + 1}</span>
                    </span>
                    <Input
                      type="time"
                      value={row.closes}
                      onChange={(e) =>
                        changeHours(i, { closes: e.target.value })
                      }
                    />
                  </label>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove hours ${i + 1}`}
                    onClick={() => {
                      // Rendered first: at the limit, Add is only enabled again after this row goes.
                      flushSync(() =>
                        change({
                          hours: handoff.hours.filter((_, j) => j !== i),
                        }),
                      );
                      addHours.current?.focus();
                    }}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <Button
          ref={addHours}
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={handoff.hours.length >= MOST_HOURS}
          onClick={() =>
            change({
              hours: [
                ...handoff.hours,
                {
                  days: ["mon", "tue", "wed", "thu", "fri"],
                  opens: "09:00",
                  closes: "18:00",
                },
              ],
            })
          }
        >
          <PlusIcon aria-hidden />
          Add hours
        </Button>
      </fieldset>

      <FormField id="handoff-timezone" label="Time zone of those hours">
        {(control) => (
          <NativeSelect
            {...control}
            className="w-full"
            value={handoff.timezone}
            onChange={(e) => change({ timezone: e.target.value })}
          >
            {!timeZones.includes(handoff.timezone) && (
              <NativeSelectOption value={handoff.timezone}>
                {handoff.timezone} (not a time zone the agent can use)
              </NativeSelectOption>
            )}
            {timeZones.map((zone) => (
              <NativeSelectOption key={zone} value={zone}>
                {zone}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField
        id="handoff-wait"
        label="Longest wait for someone to answer (seconds)"
        description="From 10 to 600. After that the transfer counts as failed."
      >
        {(control) => (
          <Input
            {...control}
            type="number"
            min={10}
            max={600}
            value={
              Number.isNaN(handoff.max_wait_secs) ? "" : handoff.max_wait_secs
            }
            onChange={(e) => change({ max_wait_secs: whole(e.target.value) })}
          />
        )}
      </FormField>
      <FormField
        id="handoff-fallback"
        label="When no one can take the call"
        description="Also offered when handoff is off, if the caller asks for a person."
      >
        {(control) => (
          <OptionsSelect
            {...control}
            options={FALLBACKS}
            value={handoff.fallback}
            onChange={(fallback) => onChange(applyFallback(handoff, fallback))}
          />
        )}
      </FormField>
      <Choice
        id="handoff-callback"
        checked={handoff.callback_allowed}
        onChange={(callbackAllowed) =>
          onChange(applyCallbackAllowed(handoff, callbackAllowed))
        }
        label="The agent may promise a call back"
        description="Promised call backs appear on the Follow-ups page; nothing calls back by itself."
      />
    </Section>
  );
}
