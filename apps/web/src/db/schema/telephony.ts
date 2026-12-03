import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { agents } from "./agents";
import { users } from "./auth";
import { organizationId, orgIsolation } from "./org-scope";

// The phone line: each workspace brings its own Vobiz account (auth id + token). The token lives in
// telephony_credentials, encrypted with CREDENTIALS_KEY and bound to the account's id, so reading the account
// never loads it. A phone number routes to one workspace (globally unique) and is answered by at most one agent.

export const TELEPHONY_PROVIDERS = ["vobiz", "voicelink"] as const;
export type TelephonyProvider = (typeof TELEPHONY_PROVIDERS)[number];

export const KYC_STATUSES = ["none", "pending", "completed", "failed"] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];
// pending: being bought; setup_failed: bought, not yet wired to our Application; releasing: rent unpaid or released
// by the workspace, never answered, and Vobiz is told (again, by the renewal job) until it confirms.
export const NUMBER_STATUSES = [
  "active",
  "pending",
  "setup_failed",
  "releasing",
] as const;
export type NumberStatus = (typeof NUMBER_STATUSES)[number];

export const telephonyAccounts = pgTable(
  "telephony_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    provider: text("provider").$type<TelephonyProvider>().notNull(),
    authId: text("auth_id").notNull(),
    // Platform-supplied numbers: a Vobiz sub-account our parent account created (authId is its SA_ id). Only its
    // KYC status and session id are kept, never what Vobiz verified (PAN, Aadhaar, address).
    managed: boolean("managed").notNull().default(false),
    kycStatus: text("kyc_status").$type<KycStatus>().notNull().default("none"),
    kycSessionId: text("kyc_session_id"),
    vobizAppId: text("vobiz_app_id"),
    // VoiceLink (authId is the reseller client's id): only the KYC step label (VoiceLink's current_step), the email
    // the client was opened with, and the number picked but not bought yet. Never anything VoiceLink verified.
    kycStep: text("kyc_step"),
    accountEmail: text("account_email"),
    pickedDidId: text("picked_did_id"),
    pickedNumber: text("picked_number"),
    connectedBy: uuid("connected_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("telephony_accounts_org_provider_unique").on(
      t.organizationId,
      t.provider,
    ),
    check(
      "telephony_accounts_provider_known",
      sql`${t.provider} in ('vobiz', 'voicelink')`,
    ),
    check(
      "telephony_accounts_kyc_status_known",
      sql`${t.kycStatus} in ('none', 'pending', 'completed', 'failed')`,
    ),
    orgIsolation(),
  ],
);

export const telephonyCredentials = pgTable(
  "telephony_credentials",
  {
    accountId: uuid("account_id")
      .primaryKey()
      .references(() => telephonyAccounts.id, { onDelete: "cascade" }),
    organizationId: organizationId(),
    secret: text("secret").notNull(), // AES-256-GCM: iv.tag.ciphertext, bound to the account's id
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  () => [orgIsolation()],
);

export const phoneNumbers = pgTable(
  "phone_numbers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => telephonyAccounts.id, { onDelete: "cascade" }),
    number: text("number").notNull(), // E.164, e.g. +918048123456
    agentId: uuid("agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    // A platform-supplied number, rented from the workspace's credits: monthly_paise every month, paid up to paid_through.
    // False with provider voicelink: assigned to the client on VoiceLink by the platform (voicelink-sync.ts): no rent,
    // never released or removed by the workspace; pending = waiting for a call channel, setup_failed = not routed.
    managed: boolean("managed").notNull().default(false),
    provider: text("provider")
      .$type<TelephonyProvider>()
      .notNull()
      .default("vobiz"),
    voicelinkDidId: text("voicelink_did_id"), // VoiceLink's id for the DID, to map it
    voicelinkOrderId: text("voicelink_order_id"), // the purchase's order id
    // From our own reseller stock: giving it up puts it back in voicelink_freed_dids, never releases it at VoiceLink.
    voicelinkStock: boolean("voicelink_stock").notNull().default(false),
    status: text("status").$type<NumberStatus>().notNull().default("active"),
    monthlyPaise: bigint("monthly_paise", { mode: "number" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }), // given to the sub-account: Retry setup skips that step
    paidThrough: timestamp("paid_through", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("phone_numbers_number_unique").on(t.number), // one number can't route to two workspaces
    uniqueIndex("phone_numbers_agent_unique").on(t.agentId), // an agent answers on one number
    check("phone_numbers_e164", sql`${t.number} ~ '^\\+[1-9][0-9]{7,14}$'`),
    check(
      "phone_numbers_provider_known",
      sql`${t.provider} in ('vobiz', 'voicelink')`,
    ),
    check(
      "phone_numbers_status_known",
      sql`${t.status} in ('active', 'pending', 'setup_failed', 'releasing')`,
    ),
    orgIsolation(),
  ],
);

/**
 * Numbers the app sold from our own VoiceLink stock and got back: still mapped at VoiceLink to the old client, so only
 * this says they're free again. Global on purpose (no organization_id, no row-level security): every workspace may be
 * offered them, and a row holds nothing of a tenant's, only the DID, the old reseller client id and the last price.
 */
export const voicelinkFreedDids = pgTable(
  "voicelink_freed_dids",
  {
    didId: text("did_id").primaryKey(),
    number: text("number").notNull(),
    clientId: text("client_id").notNull(),
    monthlyPaise: bigint("monthly_paise", { mode: "number" }).notNull(),
    freedAt: timestamp("freed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [check("voicelink_freed_dids_priced", sql`${t.monthlyPaise} > 0`)],
);

/**
 * The nonces of the workspace's Vobiz callbacks seen lately: Vobiz signs the address and a random per-request nonce,
 * not the body, so a repeated nonce is a replay. Kept a few minutes (purged as new ones arrive).
 */
export const telephonyNonces = pgTable(
  "telephony_nonces",
  {
    organizationId: organizationId(),
    nonce: text("nonce").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.nonce] }),
    index("telephony_nonces_created_idx").on(t.organizationId, t.createdAt),
    orgIsolation(),
  ],
);
