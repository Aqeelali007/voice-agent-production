import { createHmac, timingSafeEqual } from "node:crypto";

// Razorpay over its REST API (no SDK): creating an order, and checking the signatures on a payment and a webhook.
// https://razorpay.com/docs/api/orders/create/ and https://razorpay.com/docs/webhooks/validate-test/

const ORDERS_URL = "https://api.razorpay.com/v1/orders";

/** True when `signature` is the hex HMAC-SHA256 of `message` under `secret`; compared in constant time. */
export function signatureMatches(
  message: string,
  signature: unknown,
  secret: string,
) {
  if (typeof signature !== "string" || !/^[0-9a-f]{64}$/i.test(signature))
    return false;
  const expected = createHmac("sha256", secret).update(message).digest();
  return timingSafeEqual(Buffer.from(signature, "hex"), expected);
}

/** Creates an order for `amount` paise in INR and returns its id (order_…); throws when Razorpay refuses. */
export async function createRazorpayOrder(
  keys: { keyId: string; keySecret: string },
  order: { amount: number; receipt: string; notes: Record<string, string> },
) {
  const response = await fetch(ORDERS_URL, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ ...order, currency: "INR" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok)
    throw new Error(`Razorpay refused the order (HTTP ${response.status})`);
  const body = (await response.json()) as { id?: unknown; amount?: unknown };
  if (
    typeof body.id !== "string" ||
    !/^order_\w+$/.test(body.id) ||
    body.amount !== order.amount
  )
    throw new Error("Razorpay's reply to the order wasn't an order for it");
  return body.id;
}
