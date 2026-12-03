"use client";

import { InfoIcon } from "lucide-react";
import { useId, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  formatCredits,
  formatPaise,
  GST_PERCENT,
  TOPUP_PACKS,
  TOPUP_RUPEES,
  topUpQuote,
} from "@/lib/credits";
import { cn } from "@/lib/utils";

import { confirmTopUpAction, startTopUpAction } from "../actions";

// Add credits: pick a pack or type an amount, see the GST and total, and pay with Razorpay Checkout. The server
// fixes the amount in the order it creates; the balance changes once Razorpay's signature is checked.

const CHECKOUT_JS = "https://checkout.razorpay.com/v1/checkout.js";

type RazorpayCheckout = {
  open(): void;
  on(event: "payment.failed", handler: () => void): void;
};
declare global {
  interface Window {
    Razorpay?: new (options: object) => RazorpayCheckout;
  }
}

function loadCheckout() {
  return new Promise<void>((resolve, reject) => {
    if (window.Razorpay) return resolve();
    const script = document.createElement("script");
    script.src = CHECKOUT_JS;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove(); // so a later click tries again
      reject(new Error("Razorpay Checkout didn't load"));
    };
    document.body.append(script);
  });
}

/** `unavailable`: why paying isn't offered here (payments not set up, or not an owner or admin). */
export function AddCredits({ unavailable }: { unavailable?: string }) {
  const customId = useId();
  const [choice, setChoice] = useState<string>("1000");
  const [input, setInput] = useState("");
  const [tried, setTried] = useState(false); // show the custom amount's error once it's been typed in or left
  const [message, setMessage] = useState<string>();
  const [pending, startTransition] = useTransition();

  const custom = choice === "custom";
  const rupees = custom ? input : choice;
  const quote = topUpQuote(rupees);
  const error = custom && tried && !quote.valid ? quote.error : undefined;

  const pay = () =>
    startTransition(async () => {
      setMessage(undefined);
      const result = await startTopUpAction(rupees);
      if ("error" in result) return setMessage(result.error);
      try {
        await loadCheckout();
      } catch {
        return setMessage(
          "Razorpay's checkout didn't load. Check your connection and try again.",
        );
      }
      const { key, orderId, amount, notes } = result.checkout;
      const checkout = new window.Razorpay!({
        key,
        order_id: orderId,
        amount,
        currency: "INR",
        name: "Voice agents",
        description: `${formatCredits(quote.valid ? quote.creditPaise : 0)} credits`,
        notes,
        handler: (response: object) =>
          startTransition(async () => {
            const confirmed = await confirmTopUpAction(response); // redirects to Billing once credited
            setMessage(confirmed?.error);
          }),
      });
      checkout.on("payment.failed", () =>
        setMessage("The payment didn't go through. You can try again."),
      );
      checkout.open(); // Checkout runs on its own from here; the callbacks above report back
    });

  return (
    <div className="grid min-w-0 max-w-5xl gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Card>
        <CardHeader>
          <CardTitle>Choose credits</CardTitle>
        </CardHeader>
        <RadioGroup
          aria-label="Credit pack"
          value={choice}
          onValueChange={(v) => {
            setChoice(v as string);
            setMessage(undefined);
          }}
          className="gap-0 divide-y"
        >
          {TOPUP_PACKS.map((pack) => (
            <Label
              key={pack}
              className={cn(
                "cursor-pointer gap-3 px-4 py-3 font-normal leading-normal",
                choice === String(pack) && "bg-muted",
              )}
            >
              <RadioGroupItem value={String(pack)} />
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                <span className="font-semibold">{formatPaise(pack * 100)}</span>
                <span>{formatCredits(pack * 100)} credits</span>
              </span>
            </Label>
          ))}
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
                    setMessage(undefined);
                  }}
                  className="pl-6"
                />
              </div>
              <p
                id={`${customId}-help`}
                className={cn(
                  "text-xs",
                  error ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {error ??
                  `From ${formatPaise(TOPUP_RUPEES.min * 100)} to ${formatPaise(TOPUP_RUPEES.max * 100)}. One credit per rupee.`}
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
          <dd className="text-right tabular-nums">
            {formatCredits(quote.valid ? quote.creditPaise : 0)}
          </dd>
          <dt className="text-muted-foreground">Price (excl. GST)</dt>
          <dd className="text-right tabular-nums">
            {formatPaise(quote.valid ? quote.creditPaise : 0)}
          </dd>
          <dt className="text-muted-foreground">GST ({GST_PERCENT}%)</dt>
          <dd className="text-right tabular-nums">
            {formatPaise(quote.valid ? quote.gstPaise : 0)}
          </dd>
          <dt className="border-t pt-2 font-semibold">Total with tax</dt>
          <dd
            className="border-t pt-2 text-right text-lg font-semibold tabular-nums"
            aria-live="polite"
          >
            {formatPaise(quote.valid ? quote.totalPaise : 0)}
          </dd>
        </dl>
        <div className="flex flex-col gap-2 border-t p-4">
          <Button
            disabled={!quote.valid || pending || Boolean(unavailable)}
            onClick={pay}
          >
            {pending ? "Opening payment…" : "Pay with Razorpay"}
          </Button>
          <p
            role="status"
            className="flex items-start gap-2 text-muted-foreground"
          >
            {(unavailable ?? message) && (
              <>
                <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                {unavailable ?? message}
              </>
            )}
          </p>
        </div>
      </Card>
    </div>
  );
}
