import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./auth";
import { organizationId, orgIsolation } from "./org-scope";

// Prepaid credits (1 credit = ₹1 = 100 paise), kept in paise so later prices with a markup aren't rounded. Every
// movement is a ledger row; credit_balances holds the running total, changed in the same transaction as the row,
// and can't go below zero (src/server/billing/credits.ts).

export const CREDIT_KINDS = [
  "topup",
  "number_purchase",
  "number_renewal",
  "refund",
  "adjustment",
  "call_minutes", // a phone call on a platform-supplied number, per started minute
] as const;
export type CreditKind = (typeof CREDIT_KINDS)[number];

export const creditBalances = pgTable(
  "credit_balances",
  {
    organizationId: organizationId().primaryKey(),
    paise: bigint("paise", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check("credit_balances_not_negative", sql`${t.paise} >= 0`),
    orgIsolation(),
  ],
);

export const creditEntries = pgTable(
  "credit_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    kind: text("kind").$type<CreditKind>().notNull(),
    paise: bigint("paise", { mode: "number" }).notNull(), // signed: spends are negative
    reference: text("reference"), // e.g. the Razorpay payment id, or the phone number's id
    description: text("description"), // what the statement shows, e.g. the number bought
    key: text("key").notNull(), // idempotency: a replayed webhook or retried spend lands on the same key
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("credit_entries_org_key_unique").on(t.organizationId, t.key),
    index("credit_entries_org_created_idx").on(t.organizationId, t.createdAt),
    check(
      "credit_entries_kind_known",
      sql`${t.kind} in ('topup','number_purchase','number_renewal','refund','adjustment','call_minutes')`,
    ),
    check("credit_entries_not_zero", sql`${t.paise} <> 0`),
    orgIsolation(),
  ],
);

export const ORDER_STATUSES = ["created", "paid"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** A Razorpay order we created for a top-up: what it charges (with GST) and the credits it buys (without). */
export const creditOrders = pgTable(
  "credit_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    orderId: text("order_id").notNull(), // Razorpay's, order_…
    creditPaise: bigint("credit_paise", { mode: "number" }).notNull(),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(), // charged: credits plus GST
    status: text("status").$type<OrderStatus>().notNull().default("created"),
    paymentId: text("payment_id"),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("credit_orders_order_unique").on(t.orderId),
    check("credit_orders_status_known", sql`${t.status} in ('created','paid')`),
    check(
      "credit_orders_amounts",
      sql`${t.creditPaise} > 0 and ${t.amountPaise} >= ${t.creditPaise}`,
    ),
    orgIsolation(),
  ],
);
