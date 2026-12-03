import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { z } from "zod";

import { creditOrders } from "@/db/schema";
import { env, razorpayKeys } from "@/env";
import { formatPaise, topUpQuote } from "@/lib/credits";
import { addCredits } from "@/server/billing/credits";
import {
  createRazorpayOrder,
  signatureMatches,
} from "@/server/billing/razorpay";
import { readLimited } from "@/server/request-body";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

// Top-ups through Razorpay. We create the order (credits plus GST, the amount fixed here), Checkout takes the
// payment, and the order is credited once: by the browser's signed confirmation or Razorpay's signed webhook,
// whichever lands first, on the same ledger key. Only the order's own credits are added, never a sent amount.

export const PAYMENTS_HELP =
  "Payments aren't set up yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to the repo's .env, then restart the dashboard.";
const MANAGERS_ONLY = "Only the workspace's owners and admins can add credits.";
const NOT_CONFIRMED =
  "We couldn't confirm this payment. If you were charged, your credits will appear once Razorpay tells us.";

export const paymentsConfigured = () => Boolean(razorpayKeys());

/** Starts a top-up of `rupees` of credits: a Razorpay order, and what Checkout needs to open it. */
export async function startTopUp(
  scope: OrgScope,
  rupees: unknown,
): Promise<
  | { error: string }
  | {
      checkout: {
        key: string;
        orderId: string;
        amount: number;
        notes: Record<string, string>;
      };
    }
> {
  if (!canManage(scope)) return { error: MANAGERS_ONLY };
  const keys = razorpayKeys();
  if (!keys) return { error: PAYMENTS_HELP };
  const quote = topUpQuote(rupees);
  if (!quote.valid) return { error: quote.error };

  const id = randomUUID(); // our row's id is the receipt (Razorpay allows 40 characters)
  // Razorpay copies the order's notes into order.paid webhooks; Checkout puts them on the payment too.
  const notes = { organization_id: scope.organizationId };
  let orderId: string;
  try {
    orderId = await createRazorpayOrder(keys, {
      amount: quote.totalPaise,
      receipt: id,
      notes: { ...notes, credit_paise: String(quote.creditPaise) },
    });
  } catch (error) {
    console.error("creating a Razorpay order failed", error);
    return {
      error: "Razorpay couldn't start the payment. Try again in a minute.",
    };
  }
  await withOrg(scope.organizationId, (tx) =>
    tx.insert(creditOrders).values({
      id,
      organizationId: scope.organizationId,
      orderId,
      creditPaise: quote.creditPaise,
      amountPaise: quote.totalPaise,
      createdBy: scope.userId,
    }),
  );
  return {
    checkout: { key: keys.keyId, orderId, amount: quote.totalPaise, notes },
  };
}

/**
 * Credits a paid order of the workspace once. Unknown: the workspace has no such order, or `paidPaise` (from a
 * webhook) isn't what the order charges; nothing is credited then.
 */
async function creditOrder(
  organizationId: string,
  orderId: string,
  paymentId: string,
  paidPaise?: number,
): Promise<"credited" | "already" | "unknown"> {
  return withOrg(organizationId, async (tx) => {
    const [order] = await tx
      .select()
      .from(creditOrders)
      .where(eq(creditOrders.orderId, orderId));
    if (!order) return "unknown";
    if (paidPaise !== undefined && paidPaise !== order.amountPaise) {
      console.warn(
        `Razorpay payment ${paymentId} doesn't match its order's amount`,
      );
      return "unknown";
    }
    const { duplicate } = await addCredits(
      {
        organizationId,
        kind: "topup",
        paise: order.creditPaise,
        key: `razorpay:${orderId}`,
        reference: paymentId,
        description: `Top-up, paid ${formatPaise(order.amountPaise)} with GST`,
        createdBy: order.createdBy,
      },
      tx,
    );
    if (duplicate) return "already";
    await tx
      .update(creditOrders)
      .set({ status: "paid", paymentId, paidAt: new Date() })
      .where(eq(creditOrders.id, order.id));
    return "credited";
  });
}

const Confirmation = z.object({
  razorpay_order_id: z.string().max(100),
  razorpay_payment_id: z.string().max(100),
  razorpay_signature: z.string().max(200),
});

/** Checkout's success callback, sent on by the browser: credits the order when Razorpay's signature holds. */
export async function confirmTopUp(
  scope: OrgScope,
  input: unknown,
): Promise<{ error?: string }> {
  const keys = razorpayKeys();
  if (!keys) return { error: PAYMENTS_HELP };
  const payment = Confirmation.safeParse(input);
  if (!payment.success) return { error: NOT_CONFIRMED };
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId } =
    payment.data;
  if (
    !signatureMatches(
      `${orderId}|${paymentId}`,
      payment.data.razorpay_signature,
      keys.keySecret,
    )
  )
    return { error: NOT_CONFIRMED };
  const result = await creditOrder(scope.organizationId, orderId, paymentId);
  return result === "unknown" ? { error: NOT_CONFIRMED } : {};
}

const Entity = z.object({ entity: z.looseObject({}) });
const Webhook = z.object({
  event: z.string(),
  payload: z.object({ payment: Entity.optional(), order: Entity.optional() }),
});
const Payment = z.object({
  id: z.string().max(100),
  order_id: z.string().max(100),
  amount: z.number(),
});
const Org = z.object({ notes: z.object({ organization_id: z.uuid() }) }); // notes can be [] when empty

const MAX_WEBHOOK = 256 * 1024; // a payment event is a few KB

/** Razorpay's webhook (payment.captured, order.paid): credits the paid order once; a bad signature gets 400. */
export async function razorpayWebhook(request: Request) {
  const secret = env("RAZORPAY_WEBHOOK_SECRET");
  if (!secret) return new Response(null, { status: 503 });
  const body = await readLimited(request, MAX_WEBHOOK);
  if (body === undefined) return new Response(null, { status: 413 });
  if (
    !signatureMatches(body, request.headers.get("x-razorpay-signature"), secret)
  )
    return new Response(null, { status: 400 });

  let event: z.infer<typeof Webhook>;
  try {
    event = Webhook.parse(JSON.parse(body));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (event.event !== "payment.captured" && event.event !== "order.paid")
    return new Response(null, { status: 200 }); // other events aren't ours to act on

  const order = event.payload.order?.entity;
  const payment = Payment.safeParse(event.payload.payment?.entity);
  const organizationId =
    Org.safeParse(order).data?.notes.organization_id ??
    Org.safeParse(event.payload.payment?.entity).data?.notes.organization_id;
  if (!payment.success || !organizationId) {
    console.warn(
      `Razorpay ${event.event} without a workspace's order; ignored`,
    );
    return new Response(null, { status: 200 });
  }
  const result = await creditOrder(
    organizationId,
    payment.data.order_id,
    payment.data.id,
    payment.data.amount,
  );
  if (result === "unknown")
    console.warn(`Razorpay ${event.event} for an order we don't know; ignored`);
  return new Response(null, { status: 200 });
}
