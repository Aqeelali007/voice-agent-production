"use client";

import { InfoIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardAction, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";
import {
  CUSTOM_TOPUP,
  SAMPLE_PACKS,
  TAX_RATE,
  type Tier,
  TIERS,
} from "@/lib/sample/data";
import { formatRupees, topUpQuote } from "@/lib/sample/topup";

// Add credits, on sample packs: pick a pack or type an amount, see what it buys at a tier, and the total with GST.
// Continue only says payments aren't connected; nothing is charged.

const TIER_OPTIONS = (Object.keys(TIERS) as Tier[]).map((tier) => ({
  value: tier,
  label: tier,
}));
const NUMBER = new Intl.NumberFormat("en-IN");

export function AddCredits() {
  const customId = useId();
  const [tier, setTier] = useState<Tier>("Standard");
  const [choice, setChoice] = useState<string>("p1000");
  const [input, setInput] = useState("");
  const [tried, setTried] = useState(false); // show the custom amount's error once it's been typed in or left
  const [notice, setNotice] = useState(false);

  const custom = choice === "custom";
  const pack = SAMPLE_PACKS.find((p) => p.id === choice);
  const quote = topUpQuote(
    pack ? { kind: "pack", pack } : { kind: "custom", input },
    tier,
  );
  const error = custom && tried && !quote.valid ? quote.error : undefined;

  return (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-[1fr_20rem]">
      <Card>
        <CardHeader>
          <CardTitle>Choose credits</CardTitle>
          <CardAction>
            <SegmentedControl
              aria-label="Voice tier, for talk time"
              options={TIER_OPTIONS}
              value={tier}
              onValueChange={setTier}
            />
          </CardAction>
        </CardHeader>
        <RadioGroup
          aria-label="Credit pack"
          value={choice}
          onValueChange={(v) => {
            setChoice(v as string);
            setNotice(false);
          }}
          className="gap-0 divide-y"
        >
          {SAMPLE_PACKS.map((p) => {
            const q = topUpQuote({ kind: "pack", pack: p }, tier);
            return (
              <Label
                key={p.id}
                className={cn(
                  "cursor-pointer gap-3 px-4 py-3 font-normal leading-normal",
                  choice === p.id && "bg-muted",
                )}
              >
                <RadioGroupItem value={p.id} />
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                  <span className="font-semibold">{formatRupees(p.rupees)}</span>
                  <span>{NUMBER.format(p.credits)} credits</span>
                  {p.bonus > 0 && (
                    <span className="text-success">
                      +{NUMBER.format(p.bonus)} bonus
                    </span>
                  )}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  about {NUMBER.format(q.minutes)} min of talk
                </span>
              </Label>
            );
          })}
          <div
            className={cn(
              "flex flex-wrap items-center gap-3 px-4 py-3",
              custom && "bg-muted",
            )}
          >
            <Label className="cursor-pointer gap-3 font-normal">
              <RadioGroupItem value="custom" />
              Custom amount
            </Label>
            <div className="flex flex-1 flex-col gap-1">
              <div className="relative max-w-48">
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                >
                  ₹
                </span>
                <Input
                  id={customId}
                  inputMode="numeric"
                  aria-label="Custom amount in rupees"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={`${customId}-help`}
                  placeholder="1,500"
                  value={input}
                  onBlur={() => setTried(true)}
                  // Typing picks Custom; only tabbing through leaves the chosen pack alone.
                  onChange={(e) => {
                    setInput(e.target.value);
                    setTried(true);
                    setChoice("custom");
                    setNotice(false);
                  }}
                  className="pl-6"
                />
              </div>
              <p
                id={`${customId}-help`}
                className={cn("text-xs", error ? "text-destructive" : "text-muted-foreground")}
              >
                {error ??
                  `From ${formatRupees(CUSTOM_TOPUP.min)} to ${formatRupees(CUSTOM_TOPUP.max)}. One credit per rupee, no bonus.`}
              </p>
            </div>
          </div>
        </RadioGroup>
      </Card>

      <Card className="h-fit">
        <CardHeader>
          <CardTitle>Summary</CardTitle>
        </CardHeader>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 p-4">
          <dt className="text-muted-foreground">Credits</dt>
          <dd className="text-right tabular-nums">{NUMBER.format(quote.credits)}</dd>
          <dt className="text-muted-foreground">Bonus credits</dt>
          <dd className="text-right tabular-nums">{NUMBER.format(quote.bonus)}</dd>
          <dt className="text-muted-foreground">Talk time ({tier})</dt>
          <dd className="text-right tabular-nums">about {NUMBER.format(quote.minutes)} min</dd>
          <dt className="text-muted-foreground">Price</dt>
          <dd className="text-right tabular-nums">{formatRupees(quote.rupees)}</dd>
          <dt className="text-muted-foreground">GST ({TAX_RATE * 100}%)</dt>
          <dd className="text-right tabular-nums">{formatRupees(quote.tax)}</dd>
          <dt className="border-t pt-2 font-semibold">Total with tax</dt>
          <dd className="border-t pt-2 text-right text-lg font-semibold tabular-nums" aria-live="polite">
            {formatRupees(quote.total)}
          </dd>
        </dl>
        <div className="flex flex-col gap-2 border-t p-4">
          <Button
            disabled={!quote.valid}
            onClick={() => setNotice(true)}
          >
            Continue
          </Button>
          <p role="status" className="flex items-start gap-2 text-muted-foreground">
            {notice && (
              <>
                <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                Payments aren&apos;t connected yet, so nothing was charged.
              </>
            )}
          </p>
        </div>
      </Card>
    </div>
  );
}
