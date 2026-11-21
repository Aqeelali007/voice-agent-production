"use client";

import { ArrowRightIcon, ChevronDownIcon, SearchIcon, SearchXIcon } from "lucide-react";
import { useState } from "react";

import { EmptyState } from "@/components/empty-state";
import { NotConnectedButton } from "@/components/not-connected";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SAMPLE_NUMBERS, type SampleNumber } from "@/lib/sample/data";
import {
  findNumbers,
  NUMBERS_PAGE,
  SEARCH_EXAMPLE,
} from "@/lib/sample/numbers";
import { formatRupees } from "@/lib/sample/topup";

const KINDS = [
  { value: "Mobile", label: "Mobile" },
  { value: "Landline", label: "Landline" },
] as const;

/** Picking a number to buy, from sample numbers. Buying needs telephony, so Next says it isn't connected. */
export function ChooseNumber() {
  const [kind, setKind] = useState<SampleNumber["kind"]>("Mobile");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(NUMBERS_PAGE);
  const [picked, setPicked] = useState<string | null>(null);
  const found = findNumbers(SAMPLE_NUMBERS, kind, query);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Choose a number</CardTitle>
        <CardAction>
          <SegmentedControl
            aria-label="Kind of number"
            options={KINDS}
            value={kind}
            onValueChange={(k) => {
              setKind(k);
              setShown(NUMBERS_PAGE);
              setPicked(null);
            }}
          />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            inputMode="numeric"
            aria-label="Search by digits"
            placeholder={`Digits you'd like in it, e.g. ${SEARCH_EXAMPLE}`}
            className="pl-8"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value.replace(/\D/g, "")); // digits only: letters would match every number
              setShown(NUMBERS_PAGE);
            }}
          />
        </div>
        {found.length === 0 ? (
          <EmptyState
            icon={SearchXIcon}
            title="No numbers match"
            text="Try fewer digits, or switch between mobile and landline."
            action={
              <Button variant="outline" size="sm" onClick={() => setQuery("")}>
                Clear search
              </Button>
            }
          />
        ) : (
          <RadioGroup
            aria-label={`${kind} numbers`}
            value={picked}
            onValueChange={(v) => setPicked(v as string)}
            className="gap-0 divide-y rounded-lg border"
          >
            {found.slice(0, shown).map((n) => (
              <label
                key={n.number}
                className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-muted has-data-checked:bg-muted"
              >
                <RadioGroupItem value={n.number} />
                <span className="flex-1 font-mono">{n.number}</span>
                <span className="text-muted-foreground">
                  {formatRupees(n.monthlyPrice)}/month
                </span>
              </label>
            ))}
          </RadioGroup>
        )}
        {shown < found.length && (
          <Button
            variant="outline"
            size="sm"
            className="w-fit self-center"
            onClick={() => setShown((s) => s + NUMBERS_PAGE)}
          >
            Load more
          </Button>
        )}
      </CardContent>
      <CardFooter>
        <p className="text-muted-foreground" aria-live="polite">
          {picked ? `Picked ${picked}` : "Pick a number to continue."}
        </p>
        <NotConnectedButton
          variant="default"
          className="ml-auto"
          disabled={!picked}
          what="Buying a phone number needs telephony, which isn't connected to your workspace yet."
        >
          Next
          <ArrowRightIcon data-icon="inline-end" aria-hidden />
        </NotConnectedButton>
      </CardFooter>
    </Card>
  );
}

/** How many calls can run at the same time on a number; collapsible. */
export function CallsAtOnce() {
  const [open, setOpen] = useState(true);
  return (
    <Card>
      <CardHeader className={open ? undefined : "border-b-0"}>
        <CardTitle>
          <button
            type="button"
            aria-expanded={open}
            aria-controls="calls-at-once"
            onClick={() => setOpen((o) => !o)}
            className="flex items-center gap-1.5 rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Calls at once
            <ChevronDownIcon
              aria-hidden
              className={open ? "size-4 rotate-180" : "size-4"}
            />
          </button>
        </CardTitle>
        <span className="ml-auto text-xs text-muted-foreground">2 included</span>
      </CardHeader>
      {open && (
        <CardContent id="calls-at-once" className="flex flex-col gap-2 text-muted-foreground">
          <p>
            Each number can carry 2 calls at the same time. When both lines are busy, the next caller is
            listed under Missed callers.
          </p>
          <p>Need more lines for busy hours? You&apos;ll be able to add them here.</p>
        </CardContent>
      )}
    </Card>
  );
}
