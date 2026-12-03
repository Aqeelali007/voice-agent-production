// Prepaid credits, shared by the Add credits page and the server: one credit is ₹1 (100 paise). A top-up is a
// whole number of rupees of credits; the customer pays that plus 18% GST, and only the credits reach the balance.

export const PAISE_PER_CREDIT = 100;
export const GST_PERCENT = 18;
export const TOPUP_RUPEES = { min: 100, max: 100_000 } as const;
export const TOPUP_PACKS = [500, 1000, 2500, 5000, 10_000] as const; // ₹ of credits

const RUPEES = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const CREDITS = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

/** "₹1,00,000" or "₹1,180.50". */
export const formatPaise = (paise: number) => RUPEES.format(paise / 100);

/** "1,234" or "12.5": credits from paise. */
export const formatCredits = (paise: number) =>
  CREDITS.format(paise / PAISE_PER_CREDIT);

/** What's wrong with a top-up amount in rupees (typed, or sent to the server), or undefined if it's fine. */
export function topUpError(input: unknown) {
  const text = String(input ?? "").replace(/[\s,]/g, "");
  if (!text) return "Enter an amount.";
  if (!/^\d+$/.test(text)) return "Enter a whole number of rupees.";
  const rupees = Number(text);
  if (rupees < TOPUP_RUPEES.min)
    return `The smallest top-up is ${formatPaise(TOPUP_RUPEES.min * 100)}.`;
  if (rupees > TOPUP_RUPEES.max)
    return `The largest top-up is ${formatPaise(TOPUP_RUPEES.max * 100)}.`;
}

/** The credits a valid amount buys, the GST on them and the total to pay, all in paise. */
export function topUpQuote(input: unknown) {
  const error = topUpError(input);
  if (error) return { valid: false as const, error };
  const creditPaise = Number(String(input).replace(/[\s,]/g, "")) * 100;
  const gstPaise = (creditPaise * GST_PERCENT) / 100; // whole rupees × 18 is whole paise
  return {
    valid: true as const,
    creditPaise,
    gstPaise,
    totalPaise: creditPaise + gstPaise,
  };
}
