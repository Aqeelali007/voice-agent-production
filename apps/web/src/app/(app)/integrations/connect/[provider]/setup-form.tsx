"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import {
  disconnectIntegrationAction,
  saveConnectionSettingsAction,
} from "./actions";

const FIELDS = [
  ["firstName", "First name"],
  ["lastName", "Last name"],
  ["email", "Email"],
  ["phone", "Phone"],
  ["company", "Company"],
  ["source", "Source"],
  ["notes", "Notes"],
] as const;

type OpenHours = { open: string; close: string } | null;
/** Mirrors the server's booking rules (the server validates them again on save). Hours run Sunday first. */
export type BookingRulesValue = {
  hours: OpenHours[];
  slotMinutes: number;
  bufferMinutes: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
};

type Initial = {
  bookingRules?: BookingRulesValue;
  calendarId?: string;
  spreadsheetId?: string;
  sheetName?: string;
  range?: string;
  mapping?: Record<string, string>;
};

/** Target settings a manager enters after OAuth: a calendar, or a spreadsheet with its column mapping. */
export function SetupForm({
  integrationId,
  provider,
  initial,
  agentId,
}: {
  agentId?: string;
  integrationId: string;
  provider: "google_calendar" | "google_sheets";
  initial: Initial;
}) {
  const [message, setMessage] = useState<{ error?: string; ok?: string }>();
  const [pending, start] = useTransition();
  const [rules, setRules] = useState(initial.bookingRules);

  function submit(form: FormData) {
    const text = (key: string) => String(form.get(key) ?? "");
    const input =
      provider === "google_calendar"
        ? { calendarId: text("calendarId"), bookingRules: rules }
        : {
            spreadsheetId: text("spreadsheetId"),
            sheetName: text("sheetName"),
            range: text("range"),
            mapping: Object.fromEntries(
              FIELDS.map(([key]) => [key, text(`map_${key}`)]),
            ),
          };
    start(async () => {
      const result = await saveConnectionSettingsAction(
        integrationId,
        input,
        agentId,
      );
      setMessage(
        result.error
          ? { error: result.error }
          : {
              ok: result.attached
                ? "Saved. Added to the agent's draft: approve it to use on calls."
                : "Saved.",
            },
      );
    });
  }

  return (
    <form action={submit} className="flex flex-col gap-4">
      {provider === "google_calendar" ? (
        <TextField
          name="calendarId"
          label="Calendar ID"
          hint='Use "primary" for your main calendar, or paste another calendar&apos;s ID from its settings.'
          defaultValue={initial.calendarId ?? "primary"}
        />
      ) : null}
      {provider === "google_calendar" && rules && (
        <BookingRulesFields rules={rules} onChange={setRules} />
      )}
      {provider === "google_calendar" ? null : (
        <>
          <TextField
            name="spreadsheetId"
            label="Spreadsheet ID"
            hint="The long ID between /d/ and /edit in the sheet's address."
            defaultValue={initial.spreadsheetId}
          />
          <TextField
            name="sheetName"
            label="Sheet (tab) name"
            defaultValue={initial.sheetName}
          />
          <TextField
            name="range"
            label="Range (optional)"
            hint="Leave empty to use columns A to Z."
            defaultValue={initial.range}
            required={false}
          />
          <fieldset className="grid grid-cols-2 gap-3">
            <legend className="mb-2 text-sm font-medium">
              Which column holds each field
            </legend>
            {FIELDS.map(([key, label]) => (
              <div key={key} className="flex flex-col gap-1">
                <Label htmlFor={`map_${key}`}>{label}</Label>
                <Input
                  id={`map_${key}`}
                  name={`map_${key}`}
                  placeholder="Column letter, e.g. A"
                  maxLength={3}
                  defaultValue={initial.mapping?.[key]}
                />
              </div>
            ))}
          </fieldset>
        </>
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save setup"}
        </Button>
        {message?.error && (
          <p role="alert" className="text-sm text-destructive">
            {message.error}
          </p>
        )}
        {message?.ok && (
          <p role="status" className="text-sm text-muted-foreground">
            {message.ok}
          </p>
        )}
      </div>
    </form>
  );
}

const DAYS = [
  ["Monday", 1],
  ["Tuesday", 2],
  ["Wednesday", 3],
  ["Thursday", 4],
  ["Friday", 5],
  ["Saturday", 6],
  ["Sunday", 0],
] as const;
const NUMBERS = [
  ["slotMinutes", "Appointment length (minutes)", 5, 240],
  ["bufferMinutes", "Gap between appointments (minutes)", 0, 120],
  ["minNoticeMinutes", "Minimum notice (minutes)", 0, 10080],
  ["maxDaysAhead", "Book up to (days ahead)", 1, 365],
] as const;

/** When callers can book: open hours per weekday and the four numbers the agent's availability checks use. */
function BookingRulesFields({
  rules,
  onChange,
}: {
  rules: BookingRulesValue;
  onChange: (rules: BookingRulesValue) => void;
}) {
  const setDay = (day: number, hours: OpenHours) =>
    onChange({
      ...rules,
      hours: rules.hours.map((current, index) =>
        index === day ? hours : current,
      ),
    });
  return (
    <>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Booking hours</legend>
        <p className="text-xs text-muted-foreground">
          Callers can only book inside these hours, in the business time zone.
        </p>
        {DAYS.map(([label, day]) => {
          const hours = rules.hours[day] ?? null;
          return (
            <div key={day} className="flex items-center gap-3">
              <span className="w-24 text-sm">{label}</span>
              <Checkbox
                id={`open-${day}`}
                aria-label={`${label} is open`}
                checked={hours !== null}
                onCheckedChange={(open) =>
                  setDay(day, open ? { open: "09:00", close: "18:00" } : null)
                }
              />
              {hours ? (
                <>
                  <Input
                    type="time"
                    aria-label={`${label} opens`}
                    className="w-32"
                    value={hours.open}
                    onChange={(event) =>
                      setDay(day, { ...hours, open: event.target.value })
                    }
                  />
                  <span className="text-sm text-muted-foreground">to</span>
                  <Input
                    type="time"
                    aria-label={`${label} closes`}
                    className="w-32"
                    value={hours.close}
                    onChange={(event) =>
                      setDay(day, { ...hours, close: event.target.value })
                    }
                  />
                </>
              ) : (
                <span className="text-sm text-muted-foreground">Closed</span>
              )}
            </div>
          );
        })}
      </fieldset>
      <fieldset className="grid grid-cols-2 gap-3">
        <legend className="mb-2 text-sm font-medium">Appointment rules</legend>
        {NUMBERS.map(([key, label, min, max]) => (
          <div key={key} className="flex flex-col gap-1">
            <Label htmlFor={key}>{label}</Label>
            <Input
              id={key}
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              value={rules[key]}
              onChange={(event) =>
                onChange({ ...rules, [key]: Number(event.target.value) })
              }
            />
          </div>
        ))}
      </fieldset>
    </>
  );
}

function TextField({
  name,
  label,
  hint,
  defaultValue,
  required = true,
}: {
  name: string;
  label: string;
  hint?: string;
  defaultValue?: string;
  required?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        required={required}
        defaultValue={defaultValue}
        aria-describedby={hint ? `${name}-hint` : undefined}
      />
      {hint && (
        <p id={`${name}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

export function DisconnectButton({ integrationId }: { integrationId: string }) {
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <div className="flex items-center gap-3">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => {
          if (!window.confirm("Disconnect? Agents stop using it immediately."))
            return;
          start(async () => {
            setError((await disconnectIntegrationAction(integrationId)).error);
          });
        }}
      >
        Disconnect
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
