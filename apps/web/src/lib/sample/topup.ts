import { type CreditPack, CUSTOM_TOPUP, RUPEES_PER_CREDIT, type Tier } from "./data";
import { priceWithTax, talkTimeLeft } from "./derive";

// Add credits: what a pack or a custom amount buys and costs. Sample only: no payments are connected.

const RUPEES = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

/** "₹1,00,000". */
export const formatRupees = (rupees: number) => RUPEES.format(rupees);

/** What's wrong with a typed custom amount, or undefined if it's fine. */
export function customAmountError(input: string) {
  const text = input.replace(/[\s,]/g, "");
  if (!text) return "Enter an amount.";
  if (!/^\d+$/.test(text)) return "Enter a whole number of rupees.";
  const rupees = Number(text);
  if (rupees < CUSTOM_TOPUP.min)
    return `The smallest top-up is ${formatRupees(CUSTOM_TOPUP.min)}.`;
  if (rupees > CUSTOM_TOPUP.max)
    return `The largest top-up is ${formatRupees(CUSTOM_TOPUP.max)}.`;
}

export type TopUpChoice =
  | { kind: "pack"; pack: CreditPack }
  | { kind: "custom"; input: string };

/** The price, GST and total, and the credits and whole minutes of talk they buy at a tier. */
export function topUpQuote(choice: TopUpChoice, tier: Tier) {
  const error =
    choice.kind === "custom" ? customAmountError(choice.input) : undefined;
  if (error)
    return { valid: false as const, error, rupees: 0, credits: 0, bonus: 0, minutes: 0, tax: 0, total: 0 };
  const rupees =
    choice.kind === "pack"
      ? choice.pack.rupees
      : Number(choice.input.replace(/[\s,]/g, ""));
  const credits =
    choice.kind === "pack" ? choice.pack.credits : rupees / RUPEES_PER_CREDIT;
  const bonus = choice.kind === "pack" ? choice.pack.bonus : 0;
  const total = priceWithTax(rupees);
  return {
    valid: true as const,
    rupees,
    credits,
    bonus,
    minutes: Math.floor(talkTimeLeft(credits + bonus, tier)),
    tax: total - rupees,
    total,
  };
}
