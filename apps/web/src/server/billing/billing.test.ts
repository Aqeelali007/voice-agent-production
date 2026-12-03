import { createHmac, randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { POST as webhook } from "@/app/api/billing/razorpay/webhook/route";
import { db } from "@/db";
import { creditOrders, members, users } from "@/db/schema";
import { topUpError, topUpQuote } from "@/lib/credits";
import {
  addCredits,
  creditBalance,
  creditOverview,
  refundCredits,
  spendCredits,
} from "@/server/billing/credits";
import { signatureMatches } from "@/server/billing/razorpay";
import { confirmTopUp, startTopUp } from "@/server/billing/topup";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Razorpay is simulated: its Orders API is a stubbed fetch, and its signatures are made here with test secrets.

const KEY_ID = "rzp_test_0123456789";
const KEY_SECRET = "test-key-secret";
const WEBHOOK_SECRET = "test-webhook-secret";
const hmac = (message: string, secret: string) =>
  createHmac("sha256", secret).update(message).digest("hex");

let orderSeq = 0;
const razorpay = vi.fn(async (_url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body));
  return Response.json({
    id: `order_T${++orderSeq}`,
    entity: "order",
    amount: body.amount,
    currency: body.currency,
    receipt: body.receipt,
    status: "created",
    notes: body.notes,
  });
});

beforeEach(() => {
  vi.stubEnv("RAZORPAY_KEY_ID", KEY_ID);
  vi.stubEnv("RAZORPAY_KEY_SECRET", KEY_SECRET);
  vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", WEBHOOK_SECRET);
  vi.stubGlobal("fetch", razorpay);
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  razorpay.mockClear();
});

async function newScope(): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

async function memberOf(owner: OrgScope): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Ravi", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  await db.insert(members).values({
    organizationId: owner.organizationId,
    userId: user!.id,
    role: "member",
    createdAt: new Date(),
  });
  return {
    userId: user!.id,
    organizationId: owner.organizationId,
    role: "member",
  };
}

const spend = (scope: OrgScope, paise: number, key: string = randomUUID()) =>
  spendCredits({
    organizationId: scope.organizationId,
    kind: "number_purchase",
    paise,
    key,
  });
const topUp = (scope: OrgScope, paise: number, key: string = randomUUID()) =>
  addCredits({
    organizationId: scope.organizationId,
    kind: "topup",
    paise,
    key,
  });

async function order(scope: OrgScope, rupees = "1000") {
  const result = await startTopUp(scope, rupees);
  if ("error" in result) throw new Error(result.error);
  return result.checkout;
}

function webhookRequest(event: object, signature?: string) {
  const body = JSON.stringify(event);
  return new Request("http://internal:3000/api/billing/razorpay/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-razorpay-signature": signature ?? hmac(body, WEBHOOK_SECRET),
    },
    body,
  });
}

const capturedEvent = (
  checkout: { orderId: string; amount: number; notes: object },
  paymentId: string,
) => ({
  entity: "event",
  event: "payment.captured",
  payload: {
    payment: {
      entity: {
        id: paymentId,
        entity: "payment",
        amount: checkout.amount,
        currency: "INR",
        status: "captured",
        order_id: checkout.orderId,
        notes: checkout.notes,
      },
    },
  },
});

const paidEvent = (
  checkout: { orderId: string; amount: number; notes: object },
  paymentId: string,
) => ({
  entity: "event",
  event: "order.paid",
  payload: {
    payment: {
      entity: {
        id: paymentId,
        amount: checkout.amount,
        order_id: checkout.orderId,
        notes: [], // Razorpay sends [] for empty notes
      },
    },
    order: {
      entity: {
        id: checkout.orderId,
        amount: checkout.amount,
        amount_paid: checkout.amount,
        status: "paid",
        notes: checkout.notes,
      },
    },
  },
});

describe("quote", () => {
  test("credits are the amount; GST of 18% is paid on top", () => {
    expect(topUpQuote("1,000")).toEqual({
      valid: true,
      creditPaise: 100_000,
      gstPaise: 18_000,
      totalPaise: 118_000,
    });
  });

  test("whole rupees between ₹100 and ₹1,00,000", () => {
    expect(topUpError("")).toBe("Enter an amount.");
    expect(topUpError("250.5")).toBe("Enter a whole number of rupees.");
    expect(topUpError("-300")).toBe("Enter a whole number of rupees.");
    expect(topUpError(500)).toBeUndefined();
    expect(topUpError("99")).toBe("The smallest top-up is ₹100.");
    expect(topUpError("100")).toBeUndefined();
    expect(topUpError("100000")).toBeUndefined();
    expect(topUpError("100001")).toBe("The largest top-up is ₹1,00,000.");
  });
});

describe("ledger", () => {
  test("a spend needs the credits: never below zero, and a refused spend leaves no entry", async () => {
    const scope = await newScope();
    expect(await spend(scope, 100)).toEqual({
      ok: false,
      error: "insufficient",
    });
    await topUp(scope, 50_000);
    expect(await spend(scope, 50_001)).toEqual({
      ok: false,
      error: "insufficient",
    });
    expect(await spend(scope, 50_000)).toEqual({ ok: true, duplicate: false });
    expect(await creditBalance(scope)).toBe(0);
    const { entries } = await creditOverview(scope);
    expect(entries.map((e) => e.paise).sort()).toEqual([-50_000, 50_000]);
  });

  // PGlite has one connection, so these queue rather than overlap; on Postgres the conditional update locks the
  // balance row and the second spend re-checks the balance after the first commits. Either way one of them fails.
  test("concurrent spends can't overdraw", async () => {
    const scope = await newScope();
    await topUp(scope, 10_000);
    const results = await Promise.all([
      spend(scope, 7_000),
      spend(scope, 7_000),
      spend(scope, 3_000),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(await creditBalance(scope)).toBe(0);
  });

  test("the same key is applied once: a retried spend or replayed top-up changes nothing", async () => {
    const scope = await newScope();
    await topUp(scope, 10_000, "pay_1");
    expect(await topUp(scope, 10_000, "pay_1")).toEqual({ duplicate: true });
    expect(await spend(scope, 4_000, "buy_1")).toEqual({
      ok: true,
      duplicate: false,
    });
    expect(await spend(scope, 4_000, "buy_1")).toEqual({
      ok: true,
      duplicate: true,
    });
    expect(await creditBalance(scope)).toBe(6_000);
    await refundCredits({
      organizationId: scope.organizationId,
      paise: 4_000,
      key: "refund:buy_1",
    });
    expect(await creditBalance(scope)).toBe(10_000);
  });

  test("works inside the caller's transaction, and a refused spend there keeps the caller's other work", async () => {
    const scope = await newScope();
    await topUp(scope, 1_000);
    const result = await withOrg(scope.organizationId, async (tx) => {
      const ok = await spendCredits(
        {
          organizationId: scope.organizationId,
          kind: "number_renewal",
          paise: 600,
          key: "renew_1",
        },
        tx,
      );
      const refused = await spendCredits(
        {
          organizationId: scope.organizationId,
          kind: "number_renewal",
          paise: 600,
          key: "renew_2",
        },
        tx,
      );
      return [ok, refused];
    });
    expect(result).toEqual([
      { ok: true, duplicate: false },
      { ok: false, error: "insufficient" },
    ]);
    expect(await creditBalance(scope)).toBe(400);
  });

  test("amounts are positive whole paise", async () => {
    const scope = await newScope();
    expect(() => spend(scope, 0)).toThrow();
    expect(() => spend(scope, -5)).toThrow();
    expect(() => spend(scope, 1.5)).toThrow();
  });

  test("a workspace sees only its own credits", async () => {
    const [a, b] = [await newScope(), await newScope()];
    await topUp(a, 5_000);
    expect(await creditBalance(b)).toBe(0);
    expect((await creditOverview(b)).entries).toEqual([]);
  });

  test("the overview: spending net of refunds, and the last top-up", async () => {
    const scope = await newScope();
    await topUp(scope, 10_000);
    await spend(scope, 3_000, "buy_a");
    await refundCredits({
      organizationId: scope.organizationId,
      paise: 1_000,
      key: "refund_a",
    });
    const overview = await creditOverview(scope);
    expect(overview).toMatchObject({
      balancePaise: 8_000,
      spent24hPaise: 2_000,
      spent30dPaise: 2_000,
      lastTopUp: { paise: 10_000 },
    });
    expect(overview.entries).toHaveLength(3);
  });
});

describe("top-ups", () => {
  test("an order for the credits plus GST, with the workspace in its notes", async () => {
    const scope = await newScope();
    const checkout = await order(scope, "1000");
    expect(checkout).toMatchObject({
      key: KEY_ID,
      amount: 118_000,
      notes: { organization_id: scope.organizationId },
    });
    const [url, init] = razorpay.mock.calls[0]!;
    expect(url).toBe("https://api.razorpay.com/v1/orders");
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString("base64")}`,
    );
    expect(JSON.parse(String(init.body))).toMatchObject({
      amount: 118_000,
      currency: "INR",
      notes: { organization_id: scope.organizationId, credit_paise: "100000" },
    });
    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(creditOrders),
    );
    expect(row).toMatchObject({
      orderId: checkout.orderId,
      creditPaise: 100_000,
      amountPaise: 118_000,
      status: "created",
    });
  });

  test("members can't top up, nor anyone outside the limits or before payments are set up", async () => {
    const owner = await newScope();
    expect(await startTopUp(await memberOf(owner), "1000")).toEqual({
      error: "Only the workspace's owners and admins can add credits.",
    });
    expect(await startTopUp(owner, "50")).toEqual({
      error: "The smallest top-up is ₹100.",
    });
    vi.stubEnv("RAZORPAY_KEY_SECRET", "");
    expect(await startTopUp(owner, "1000")).toMatchObject({
      error: expect.stringContaining("Payments aren't set up yet"),
    });
    expect(razorpay).not.toHaveBeenCalled();
  });

  test("Razorpay refusing the order is said plainly and records nothing", async () => {
    const scope = await newScope();
    razorpay.mockResolvedValueOnce(new Response("{}", { status: 401 }));
    expect(await startTopUp(scope, "1000")).toEqual({
      error: "Razorpay couldn't start the payment. Try again in a minute.",
    });
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(creditOrders),
      ),
    ).toEqual([]);
  });

  test("the browser's signed confirmation credits the order's credits once", async () => {
    const scope = await newScope();
    const checkout = await order(scope, "2500");
    const confirmation = {
      razorpay_order_id: checkout.orderId,
      razorpay_payment_id: "pay_A1",
      razorpay_signature: hmac(`${checkout.orderId}|pay_A1`, KEY_SECRET),
      amount: 999_999_999, // a sent amount is ignored
    };
    expect(await confirmTopUp(scope, confirmation)).toEqual({});
    expect(await confirmTopUp(scope, confirmation)).toEqual({});
    expect(await creditBalance(scope)).toBe(250_000);
    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(creditOrders),
    );
    expect(row).toMatchObject({ status: "paid", paymentId: "pay_A1" });
  });

  test("a bad signature, or another workspace's order, credits nothing", async () => {
    const scope = await newScope();
    const checkout = await order(scope);
    const forged = {
      razorpay_order_id: checkout.orderId,
      razorpay_payment_id: "pay_B1",
      razorpay_signature: hmac(`${checkout.orderId}|pay_B1`, "wrong-secret"),
    };
    expect((await confirmTopUp(scope, forged)).error).toBeDefined();
    expect((await confirmTopUp(scope, { nonsense: true })).error).toBeDefined();
    const other = await newScope();
    const signed = {
      ...forged,
      razorpay_signature: hmac(`${checkout.orderId}|pay_B1`, KEY_SECRET),
    };
    expect((await confirmTopUp(other, signed)).error).toBeDefined();
    expect(await creditBalance(scope)).toBe(0);
    expect(await creditBalance(other)).toBe(0);
  });

  test("the webhook and the confirmation credit the same payment once, whichever lands first", async () => {
    const scope = await newScope();
    const checkout = await order(scope, "1000");
    expect(
      (await webhook(webhookRequest(capturedEvent(checkout, "pay_C1")))).status,
    ).toBe(200);
    expect(
      (await webhook(webhookRequest(paidEvent(checkout, "pay_C1")))).status,
    ).toBe(200);
    expect(
      (await webhook(webhookRequest(capturedEvent(checkout, "pay_C1")))).status,
    ).toBe(200);
    expect(
      await confirmTopUp(scope, {
        razorpay_order_id: checkout.orderId,
        razorpay_payment_id: "pay_C1",
        razorpay_signature: hmac(`${checkout.orderId}|pay_C1`, KEY_SECRET),
      }),
    ).toEqual({});
    expect(await creditBalance(scope)).toBe(100_000);
    expect((await creditOverview(scope)).entries).toHaveLength(1);
  });

  test("order.paid alone credits, from the order's notes", async () => {
    const scope = await newScope();
    const checkout = await order(scope, "500");
    expect(
      (await webhook(webhookRequest(paidEvent(checkout, "pay_D1")))).status,
    ).toBe(200);
    expect(await creditBalance(scope)).toBe(50_000);
  });

  test("the webhook refuses a bad signature, and credits nothing for an unknown order or a wrong amount", async () => {
    const scope = await newScope();
    const checkout = await order(scope, "1000");
    const event = capturedEvent(checkout, "pay_E1");
    expect(
      (await webhook(webhookRequest(event, hmac("x", WEBHOOK_SECRET)))).status,
    ).toBe(400);
    expect((await webhook(webhookRequest(event, "not-hex"))).status).toBe(400);

    const unknown = capturedEvent(
      { ...checkout, orderId: "order_NOPE" },
      "pay_E2",
    );
    expect((await webhook(webhookRequest(unknown))).status).toBe(200);
    const cheaper = capturedEvent({ ...checkout, amount: 100 }, "pay_E3");
    expect((await webhook(webhookRequest(cheaper))).status).toBe(200);
    const elsewhere = capturedEvent(
      {
        ...checkout,
        notes: { organization_id: (await newScope()).organizationId },
      },
      "pay_E4",
    );
    expect((await webhook(webhookRequest(elsewhere))).status).toBe(200);
    expect(await creditBalance(scope)).toBe(0);
  });

  test("without a webhook secret the webhook credits nothing", async () => {
    const scope = await newScope();
    const checkout = await order(scope);
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", "");
    expect(
      (await webhook(webhookRequest(capturedEvent(checkout, "pay_F1")))).status,
    ).toBe(503);
    expect(await creditBalance(scope)).toBe(0);
  });
});

test("signatures: hex HMAC-SHA256, compared whole", () => {
  const good = hmac("order_1|pay_1", KEY_SECRET);
  expect(signatureMatches("order_1|pay_1", good, KEY_SECRET)).toBe(true);
  expect(
    signatureMatches("order_1|pay_1", good.toUpperCase(), KEY_SECRET),
  ).toBe(true);
  expect(signatureMatches("order_1|pay_2", good, KEY_SECRET)).toBe(false);
  expect(signatureMatches("order_1|pay_1", `${good}00`, KEY_SECRET)).toBe(
    false,
  );
  expect(signatureMatches("order_1|pay_1", undefined, KEY_SECRET)).toBe(false);
});
