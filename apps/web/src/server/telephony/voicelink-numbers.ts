import { randomBytes } from "node:crypto";

import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import {
  agents,
  creditEntries,
  organizations,
  phoneNumbers,
  telephonyAccounts,
  users,
  voicelinkFreedDids,
} from "@/db/schema";
import {
  appBaseUrl,
  voicelinkClientPlan,
  voicelinkFallbackEmail,
  voicelinkMarkupSet,
  voicelinkReseller,
} from "@/env";
import { formatPaise } from "@/lib/credits";
import { audit } from "@/server/agents/agents";
import { spendCredits } from "@/server/billing/credits";
import { overLimit } from "@/server/rate-limit";
import {
  type Did,
  DOCUMENT_MIME,
  DOCUMENT_TYPES,
  MAX_DOCUMENT_BYTES,
  assignDid,
  cityList,
  clientChannels,
  createClient,
  didTypes,
  findOurClient,
  ensureRouting,
  getProfile,
  inventory,
  kycAadhaarStart,
  kycFinalSubmit,
  kycGst,
  kycPan,
  kycRegister,
  kycStatus,
  kycUpload,
  lockDid,
  mapDid,
  purchaseDid,
  purchasedDidId,
  setClientChannels,
  stateList,
  type StepResult,
} from "@/server/telephony/voicelink";
import {
  freePending,
  markAssigned,
  masked,
  systemAudit,
} from "@/server/telephony/rental";
import {
  readStock,
  type StockDid,
  stockWhereabouts,
} from "@/server/telephony/voicelink-stock";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";
import { workspaceUrls } from "@/server/telephony/voicelink-calls";
import { canManage } from "@/server/workspace";

// VoiceLink numbers for a workspace (SPEC: platform-supplied numbers). The workspace's client is opened silently
// under our reseller account with the owner's own email; VoiceLink verifies the person (KYC, run from our wizard,
// passed straight through and never kept); only once that is verified is the picked number checked, charged from
// credits, bought (lock, channel, confirm), and mapped to the client. Nothing is charged or bought before.

export const VOICELINK_RETURN_PATH = "/settings/phone-line/voicelink-return";

const MANAGERS_ONLY = {
  error: "Only the workspace's owners and admins can get or release numbers.",
};
const DOWN = {
  error:
    "VoiceLink couldn't be reached or refused the request. Try again in a minute.",
};
const TAKEN = { error: "That number was just taken. Pick another." };
const NO_CHANNEL = {
  error:
    "There's no free VoiceLink call channel for this number right now, so nothing was charged. Ask the platform admin to add one, then try again.",
};

/** What the deployment still needs before VoiceLink numbers can be offered, in words; undefined when nothing. */
export const voicelinkProblem = () =>
  !voicelinkReseller()
    ? "VoiceLink numbers aren't set up yet. Add VOICELINK_USERNAME and VOICELINK_PASSWORD to the repo's .env, then restart the dashboard."
    : !voicelinkMarkupSet()
      ? "VoiceLink numbers aren't set up yet. Add VOICELINK_PRICE_MARKUP_PAISE (0 to sell at cost) to the repo's .env, then restart the dashboard."
      : undefined;

export async function voicelinkAccount(organizationId: string) {
  const [account] = await withOrg(organizationId, (tx) =>
    tx
      .select({
        id: telephonyAccounts.id,
        clientId: telephonyAccounts.authId,
        kycStatus: telephonyAccounts.kycStatus,
        kycStep: telephonyAccounts.kycStep,
        email: telephonyAccounts.accountEmail,
        pickedDidId: telephonyAccounts.pickedDidId,
        pickedNumber: telephonyAccounts.pickedNumber,
      })
      .from(telephonyAccounts)
      .where(eq(telephonyAccounts.provider, "voicelink")),
  );
  return account;
}
type Account = NonNullable<Awaited<ReturnType<typeof voicelinkAccount>>>;

// ---- Browsing and picking -----------------------------------------------------------------------------------

export type VoicelinkList =
  | { error: string }
  | {
      numbers: Did[];
      more: boolean;
      types: { id: string; name: string }[];
    };

/** One page of VoiceLink's whole purchasable inventory (our price on each), by type and digits; our stock first. */
export async function browseVoicelink(
  scope: OrgScope,
  type: unknown,
  search: unknown,
  page: unknown = 1,
): Promise<VoicelinkList> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const problem = voicelinkProblem();
  if (problem) return { error: problem };
  const limited = await overLimit("telephony.search", scope.userId);
  if (limited) return { error: limited };
  const types = await didTypes();
  if (!types) return DOWN;
  const chosen = types.find((t) => t.id === String(type)) ?? types[0];
  const digits = String(search ?? "")
    .replace(/\D/g, "")
    .slice(0, 15);
  const n = Number(page);
  const pageNo = Number.isSafeInteger(n) && n >= 1 && n <= 1000 ? n : 1;
  // A stock number whose type we can tell is filtered like the rest; one we can't tell shows under every type.
  const typeOf = (s: StockDid) =>
    types.find(
      (t) =>
        t.id === s.typeId ||
        t.name.toLowerCase() === s.did.typeLabel.toLowerCase(),
    );
  const stock =
    pageNo === 1
      ? (await readStock()).list
          .filter(
            (s) =>
              s.did.number.includes(digits) &&
              (typeOf(s)?.id ?? chosen?.id) === chosen?.id,
          )
          .map((s) => s.did) // never the old client's id
      : [];
  const found =
    chosen &&
    (await inventory({ type: chosen.id, search: digits, page: pageNo }));
  if (!found)
    return stock.length
      ? { numbers: stock, more: false, types }
      : chosen
        ? DOWN
        : { error: "VoiceLink has no numbers to offer right now." };
  return {
    numbers: [
      ...stock,
      ...found.numbers.filter((d) => !stock.some((s) => s.id === d.id)),
    ],
    more: found.more,
    types,
  };
}

/** Numbers like `number` (its last digits), across the types we sell: shown when a pick was just taken. */
async function similarTo(number: string): Promise<Did[]> {
  const types = (await didTypes()) ?? [];
  const found: Did[] = [];
  for (const t of types.slice(0, 3)) {
    const r = await inventory({
      type: t.id,
      search: number.slice(-4),
      perPage: 5,
    });
    found.push(...(r?.numbers ?? []).filter((d) => d.number !== number));
  }
  return found.slice(0, 6);
}

/**
 * The picked number as it is now, in our stock or as VoiceLink lists it (undefined when it's gone, null when
 * VoiceLink can't say), across the types.
 */
async function findPicked(
  account: Account,
): Promise<(Did & { holder?: string }) | null | undefined> {
  const stock = await readStock();
  const own = stock.list.find(
    (s) =>
      s.did.id === account.pickedDidId && s.did.number === account.pickedNumber,
  );
  if (own) return { ...own.did, holder: own.holder };
  const digits = (account.pickedNumber ?? "").replace(/\D/g, "").slice(-10);
  for (const t of (await didTypes()) ?? []) {
    const r = await inventory({ type: t.id, search: digits, perPage: 25 });
    const hit = r?.numbers.find(
      (d) => d.id === account.pickedDidId || d.number === account.pickedNumber,
    );
    if (hit) return hit;
    if (!r) return null; // VoiceLink couldn't say: not "gone"
  }
  return stock.complete ? undefined : null;
}

/** What the picked number costs now: undefined when it's gone, null when VoiceLink can't say. */
export async function pickedPrice(scope: OrgScope) {
  const account = await voicelinkAccount(scope.organizationId);
  if (!account?.pickedNumber) return undefined;
  const hit = await findPicked(account);
  return hit === null ? null : hit ? hit.paise : undefined;
}

const emailSchema = z.email().max(254);

const MAX_EMAIL = 50; // VoiceLink's limit on a client's email

/**
 * A client's first and last name as VoiceLink wants them: 3 to 50 characters each, single-spaced, no leading or
 * trailing space. A part that's missing or too short becomes "Workspace" / "Owner".
 */
export function nameParts(name: string | null | undefined) {
  const words = (name ?? "")
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  const fit = (text: string, fallback: string) =>
    text.length >= 3 ? text.slice(0, 50).trim() : fallback;
  return {
    firstName: fit(words[0] ?? "", "Workspace"),
    lastName: fit(words.slice(1).join(" "), "Owner"),
  };
}

/** The owner's own email, or the founder's with a "+ws<id>" tag. */
function fallbackEmail(org: string) {
  const base = voicelinkFallbackEmail();
  return base?.replace("@", `+ws${org.replace(/-/g, "").slice(0, 8)}@`);
}

/** Opens the workspace's VoiceLink client (once) under our reseller account with the owner's email. */
async function ensureAccount(scope: OrgScope) {
  const org = scope.organizationId;
  const [who] = await withOrg(org, (tx) =>
    tx
      .select({ name: organizations.name, email: users.email })
      .from(organizations)
      .innerJoin(users, eq(users.id, scope.userId))
      .where(eq(organizations.id, org)),
  );
  const email = emailSchema.safeParse(who?.email);
  if (!who || !email.success) return undefined;
  const base = {
    ...nameParts(who.name),
    username: `ws${org.replace(/-/g, "").slice(0, 16)}${randomBytes(2).toString("hex")}`, // 22, of 50 allowed
    plan: voicelinkClientPlan(),
  };
  // Our own earlier client (a lost insert or a crash) is adopted, never duplicated: found by email and our username.
  const prefix = `ws${org.replace(/-/g, "").slice(0, 16)}`;
  const attempt = async (address: string) => {
    const made = await createClient({ ...base, email: address });
    if (made !== "email_taken") return made;
    const own = await findOurClient(address, prefix);
    return own ? { clientId: own } : made;
  };
  // VoiceLink takes 50 characters of email: a longer one goes straight to the fallback, which must fit too.
  const tagged = fallbackEmail(org);
  const fitting = tagged && tagged.length <= MAX_EMAIL ? tagged : undefined;
  let used = email.data;
  let made: Awaited<ReturnType<typeof attempt>> =
    used.length > MAX_EMAIL ? "email_taken" : await attempt(used);
  if (made === "email_taken" && fitting) {
    used = fitting;
    made = await attempt(used);
  }
  return typeof made === "object"
    ? { clientId: made.clientId, email: used }
    : made;
}

/**
 * The person picks a number: it's locked (reserved) at VoiceLink, and the workspace's client is opened if it has none
 * (VoiceLink emails the owner to verify). Nothing is charged.
 */
export async function pickVoicelinkNumber(
  scope: OrgScope,
  didId: unknown,
): Promise<{ error?: string; emailed?: boolean }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const problem = voicelinkProblem();
  if (problem) return { error: problem };
  const id =
    typeof didId === "string" && /^\d{1,12}$/.test(didId) ? didId : undefined;
  if (!id) return { error: "Pick a number from the list." };
  const limited = await overLimit("telephony.number", scope.userId);
  if (limited) return { error: limited };
  const org = scope.organizationId;

  // A number from our stock is only noted: there's nothing to reserve at VoiceLink.
  let number = (await readStock()).list.find((s) => s.did.id === id)?.did
    .number;
  if (!number) {
    const lock = await lockDid(id);
    if (lock === "taken") return TAKEN;
    if (!lock?.did) return DOWN;
    number = lock.did.number;
  }
  const pick = { pickedDidId: id, pickedNumber: number };

  // One first pick at a time per workspace, so two clicks open one client, not two.
  // shortcut: in-process only; another process racing is covered by adopting our own client (findOurClient).
  return serially(org, () => pickLocked(scope, pick));
}

const queues = new Map<string, Promise<unknown>>();
export function serially<T>(key: string, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(run, run);
  queues.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

async function pickLocked(
  scope: OrgScope,
  pick: { pickedDidId: string; pickedNumber: string },
): Promise<{ error?: string; emailed?: boolean }> {
  const org = scope.organizationId;
  const account = await voicelinkAccount(org);
  if (account) {
    await withOrg(org, (tx) =>
      tx
        .update(telephonyAccounts)
        .set({ ...pick, updatedAt: new Date() })
        .where(eq(telephonyAccounts.id, account.id)),
    );
    return {};
  }
  const client = await ensureAccount(scope);
  if (client === "email_taken")
    return {
      error:
        "That email address already has a VoiceLink account, and no alternative address is set up. Ask the platform admin to set VOICELINK_FALLBACK_EMAIL.",
    };
  if (client === "no_channels")
    return {
      error:
        "New numbers are paused: the platform has no free VoiceLink call channel. Ask the platform admin to add one.",
    };
  if (!client) return DOWN;
  const created = await withOrg(org, async (tx) => {
    const [row] = await tx
      .insert(telephonyAccounts)
      .values({
        organizationId: org,
        provider: "voicelink",
        authId: client.clientId,
        managed: true,
        accountEmail: client.email,
        connectedBy: scope.userId,
        ...pick,
      })
      .onConflictDoNothing()
      .returning({ id: telephonyAccounts.id });
    if (row)
      await audit(
        tx,
        scope,
        "telephony.connected",
        row.id,
        { provider: "voicelink", managed: true }, // never the password
        "workspace",
      );
    return row;
  });
  if (!created)
    return {
      error: "The phone line is being set up already. Reload the page.",
    };
  return { emailed: true };
}

// ---- KYC ----------------------------------------------------------------------------------------------------

/** Keeps only VoiceLink's status and step label; verified stays verified. */
async function saveKyc(
  org: string,
  account: Account,
  kyc: NonNullable<Awaited<ReturnType<typeof kycStatus>>>,
) {
  if (account.kycStatus === "completed") return;
  if (kyc.status === account.kycStatus && kyc.step === account.kycStep) return;
  await withOrg(org, async (tx) => {
    const [changed] = await tx
      .update(telephonyAccounts)
      .set({
        kycStatus: kyc.status,
        kycStep: kyc.step || null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(telephonyAccounts.id, account.id),
          ne(telephonyAccounts.kycStatus, "completed"),
        ),
      )
      .returning({ id: telephonyAccounts.id });
    if (changed && kyc.status !== account.kycStatus)
      await systemAudit(tx, org, `telephony.kyc_${kyc.status}`, account.id, {});
  });
}

/**
 * Reads the client's KYC from VoiceLink (never from a query string), keeps its status and step, and returns it live
 * for the wizard. Rate-limited per person: over the limit, or VoiceLink silent, it's undefined and nothing changes.
 */
export async function checkVoicelinkKyc(scope: OrgScope) {
  const account = await voicelinkAccount(scope.organizationId);
  if (!account || voicelinkProblem()) return undefined;
  if (await overLimit("telephony.kyc", scope.userId)) return undefined;
  const kyc = await kycStatus(account.clientId);
  if (kyc) await saveKyc(scope.organizationId, account, kyc);
  return kyc;
}

const text = (max: number, min = 1) => z.string().trim().min(min).max(max);
const Details = z.object({
  terms: z.literal(true),
  accountType: z.enum(["individual", "business"]),
  businessName: text(120).optional(),
  fullName: text(120),
  phone: text(20),
  billingAddress: text(300),
  state: text(100), // the name from VoiceLink's state list
  city: text(100), // the name from VoiceLink's city list
  pincode: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
});
const Pan = z.object({ holder: text(120), number: text(10, 10) });
const Gst = z.object({ gst: text(15, 15) });

/** VoiceLink's active states, for the KYC address (managers only; cached a few minutes). */
export async function listStates(scope: OrgScope) {
  if (!canManage(scope) || voicelinkProblem()) return undefined;
  if (await overLimit("telephony.search", scope.userId)) return undefined;
  return stateList();
}

/** The active cities of one of those states. */
export async function listCities(scope: OrgScope, stateId: string) {
  if (!canManage(scope) || voicelinkProblem() || !/^\d{1,10}$/.test(stateId))
    return undefined;
  if (await overLimit("telephony.search", scope.userId)) return undefined;
  return cityList(stateId);
}

/** The person's KYC data goes through to VoiceLink as typed: validated for shape, then neither kept nor logged. */
async function withClient(
  scope: OrgScope,
  run: (clientId: string) => Promise<StepResult>,
): Promise<{ error?: string; redirect?: string; notice?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const problem = voicelinkProblem();
  if (problem) return { error: problem };
  const account = await voicelinkAccount(scope.organizationId);
  if (!account) return { error: "Pick a number first." };
  if (account.kycStatus === "completed") return { error: "Already verified." };
  const limited = await overLimit("telephony.kyc", scope.userId);
  if (limited) return { error: limited };
  const r = await run(account.clientId);
  if (r.ok) {
    const kyc = await kycStatus(account.clientId);
    if (kyc) await saveKyc(scope.organizationId, account, kyc);
  }
  return r.ok
    ? { redirect: r.redirect, ...(r.notice && { notice: r.notice }) }
    : { error: r.error };
}

const BAD_INPUT = { error: "Check the details and try again." };

export async function submitKycDetails(scope: OrgScope, input: unknown) {
  if ((input as { terms?: unknown } | null)?.terms !== true)
    return { error: "Accept VoiceLink's terms and conditions to continue." };
  const d = Details.safeParse(input);
  if (!d.success) return BAD_INPUT;
  if (d.data.accountType === "business" && !d.data.businessName)
    return { error: "Add the business name." };
  return withClient(scope, (id) => kycRegister(id, d.data));
}

export async function submitKycPan(scope: OrgScope, input: unknown) {
  const d = Pan.safeParse(input);
  if (!d.success) return BAD_INPUT;
  return withClient(scope, (id) => kycPan(id, d.data.holder, d.data.number));
}

export async function submitKycGst(scope: OrgScope, input: unknown) {
  const d = Gst.safeParse(input);
  if (!d.success) return BAD_INPUT;
  return withClient(scope, (id) => kycGst(id, d.data.gst));
}

/** The DigiLocker page for Aadhaar: its https address, to send the browser to. VoiceLink forwards back to our return route. */
export async function startKycAadhaar(scope: OrgScope) {
  const result = await withClient(scope, (id) =>
    kycAadhaarStart(id, `${appBaseUrl()}${VOICELINK_RETURN_PATH}`),
  );
  if (result.redirect && !result.redirect.startsWith("https://"))
    return { error: "VoiceLink sent an address we won't open." };
  return result.redirect ? result : { error: result.error ?? DOWN.error };
}

export async function submitKycFinal(scope: OrgScope) {
  return withClient(scope, (id) => kycFinalSubmit(id));
}

/** One KYC document, streamed through to VoiceLink (jpg, png or pdf, 10 MB at most). */
export async function submitKycDocument(
  scope: OrgScope,
  type: unknown,
  file: unknown,
) {
  const kind = DOCUMENT_TYPES.find((t) => t === type);
  if (!kind || !(file instanceof Blob) || file.size === 0)
    return { error: "Choose a document to upload." };
  if (file.size > MAX_DOCUMENT_BYTES)
    return { error: "The document is over 10 MB." };
  // the selfie is a picture; the documents may also be PDFs
  if (
    !(
      kind === "user_photo" ? DOCUMENT_MIME.slice(0, 2) : DOCUMENT_MIME
    ).includes(file.type)
  )
    return {
      error:
        kind === "user_photo"
          ? "Take a photo (JPG or PNG)."
          : "Upload a JPG, PNG or PDF.",
    };
  const name = file instanceof File ? file.name : "document";
  return withClient(scope, (id) =>
    kycUpload(id, kind, file, name.slice(0, 100)),
  );
}

// ---- Buying -------------------------------------------------------------------------------------------------

/**
 * Once KYC is verified: the picked number is checked against VoiceLink again, the first month charged from credits
 * (once per row), then bought (lock, channel, confirm) and mapped to the client. A definite failure refunds and
 * frees the row; a confirm that didn't answer clearly stays pending for the daily job to settle. A number from our
 * stock isn't bought: see buyStock.
 */
export async function buyVoicelinkNumber(
  scope: OrgScope,
  shownPaise: unknown,
): Promise<{ error?: string; similar?: Did[] }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const problem = voicelinkProblem();
  if (problem) return { error: problem };
  const ceiling = Number(shownPaise);
  if (!Number.isSafeInteger(ceiling) || ceiling < 0)
    return { error: "Pick a number from the list." };
  const org = scope.organizationId;
  const account = await voicelinkAccount(org);
  if (account?.kycStatus !== "completed")
    return {
      error: "Finish verifying with VoiceLink first, then get the number.",
    };
  if (!account.pickedDidId || !account.pickedNumber)
    return { error: "Pick a number first." };
  const limited = await overLimit("telephony.number", scope.userId);
  if (limited) return { error: limited };
  const e164 = account.pickedNumber;
  const didId = account.pickedDidId;

  // Asked again at the moment of buying: money never moves on a remembered "verified".
  const live = await kycStatus(account.clientId);
  if (!live) return DOWN;
  if (live.status !== "completed") {
    await withOrg(org, (tx) =>
      tx
        .update(telephonyAccounts)
        .set({
          kycStatus: live.status,
          kycStep: live.step || null,
          updatedAt: new Date(),
        })
        .where(eq(telephonyAccounts.id, account.id)),
    );
    return {
      error:
        "VoiceLink hasn't approved your verification yet. Nothing was charged.",
    };
  }

  const hit = await findPicked(account);
  if (hit === null) return DOWN;
  if (!hit) {
    // A second click after the first took it: our own row is why it's no longer offered.
    if (await ownRow(org, e164)) return beingSetUp(e164);
    await clearPick(org, account.id);
    return { ...TAKEN, similar: await similarTo(e164) };
  }
  if (!(hit.paise > 0)) return DOWN; // never a free (or unpriced) number
  if (hit.paise > ceiling)
    return {
      error: `The price changed to ${formatPaise(hit.paise)} a month. Check it and try again.`,
    };

  const picked = { number: e164, didId, paise: hit.paise };
  if (hit.inStock)
    // One stock purchase at a time, so two can't both count on the same free channel.
    // shortcut: in-process only; with several processes one may end on "Retry setup" until a channel is added.
    return serially("voicelink-stock", () =>
      buyStock(scope, account, picked, hit.holder),
    );
  const row = await reserve(org, account, picked, false);
  if ("error" in row) return row;
  const poor = await charge(scope, row.id, picked);
  if (poor) return poor;

  // A free channel in the pool (or any, on an unlimited account) is used: only an empty pool buys one.
  const pool = await getProfile(true);
  const bought = await purchaseDid(
    didId,
    !pool ? true : !pool.unlimited && pool.available < 1,
  );
  if (!bought.ok) {
    if (!bought.definite)
      return {
        error: `We're confirming ${e164} with VoiceLink. Within a few days it's either set up here or your credits are refunded.`,
      };
    await freePending(org, row.id, e164, "VoiceLink didn't sell it");
    if (bought.taken) {
      await clearPick(org, account.id);
      return {
        error: `VoiceLink couldn't sell you ${e164}, so your credits were refunded. Pick another number.`,
        similar: await similarTo(e164),
      };
    }
    return {
      error: `VoiceLink couldn't complete the purchase of ${e164}, so your credits were refunded. Try again in a minute.`,
    };
  }
  const marked = await withOrg(org, async (tx) => {
    const [mark] = await markAssigned(tx, row.id);
    if (mark) {
      await tx
        .update(phoneNumbers)
        .set({ voicelinkOrderId: bought.orderId })
        .where(eq(phoneNumbers.id, row.id));
      await tx
        .update(telephonyAccounts)
        .set({ pickedDidId: null, pickedNumber: null, updatedAt: new Date() })
        .where(eq(telephonyAccounts.id, account.id));
      await audit(
        tx,
        scope,
        "telephony.number_bought",
        row.id,
        { number: e164, paise: hit.paise, provider: "voicelink" },
        "workspace",
      );
    }
    return Boolean(mark);
  });
  if (!marked)
    return {
      error: `We're confirming ${e164} with VoiceLink. Check back shortly.`,
    };
  return wireVoicelink(org, account, { id: row.id, number: e164, didId });
}

type Picked = { number: string; didId: string; paise: number };

const ownRow = async (org: string, number: string) =>
  (
    await withOrg(org, (tx) =>
      tx
        .select({ id: phoneNumbers.id })
        .from(phoneNumbers)
        .where(eq(phoneNumbers.number, number)),
    )
  )[0];
const beingSetUp = (number: string) => ({
  error: `${number} is already being set up. Reload the page in a minute.`,
});

/** The pending row that holds the number (globally unique, so one buyer gets it), before anything is charged. */
async function reserve(
  org: string,
  account: Account,
  picked: Picked,
  stock: boolean,
): Promise<{ id: string } | { error: string }> {
  const [row] = await withOrg(org, (tx) =>
    tx
      .insert(phoneNumbers)
      .values({
        organizationId: org,
        accountId: account.id,
        number: picked.number,
        provider: "voicelink",
        voicelinkDidId: picked.didId,
        voicelinkStock: stock,
        managed: true,
        status: "pending",
        monthlyPaise: picked.paise,
      })
      .onConflictDoNothing()
      .returning({ id: phoneNumbers.id }),
  );
  if (row) return row;
  // A row of this workspace's own for the number means this is a second click, not another buyer.
  return (await ownRow(org, picked.number)) ? beingSetUp(picked.number) : TAKEN;
}

const dropRow = (org: string, id: string) =>
  withOrg(org, (tx) => tx.delete(phoneNumbers).where(eq(phoneNumbers.id, id)));

/** The first month from credits, once per row; without enough, the row goes and the words say so. */
async function charge(scope: OrgScope, id: string, picked: Picked) {
  const spent = await spendCredits({
    organizationId: scope.organizationId,
    paise: picked.paise,
    kind: "number_purchase",
    key: `number_purchase:${id}`,
    reference: id,
    createdBy: scope.userId,
    description: `Phone number ${picked.number}: first month`,
  });
  if (spent.ok) return undefined;
  await dropRow(scope.organizationId, id);
  return {
    error: `Not enough credits: ${picked.number} costs ${formatPaise(picked.paise)} a month, the first month now. Add credits, then try again.`,
  };
}

// ---- Our own stock --------------------------------------------------------------------------------------------

/** Whether the client can take one more number: a free channel in our pool, or one it already holds. */
async function channelFree(org: string, account: Account) {
  const pool = await getProfile(true);
  if (!pool) return "unknown" as const;
  if (pool.unlimited || pool.available >= 1) return "yes" as const;
  const held = await clientChannels(account.clientId);
  return held !== undefined && held > (await liveNumbers(org, account.id))
    ? ("yes" as const)
    : ("no" as const);
}

/** Raises the client's channels to include the pending number; nothing to do on an unlimited account. */
const makeRoom = async (org: string, account: Account, id: string) =>
  Boolean((await getProfile())?.unlimited) ||
  (await setChannels(org, account, id));

/** A stock purchase that didn't happen: refunded, back on the shelf, and the channel back in the pool. */
async function undoStock(org: string, id: string, number: string) {
  await freePending(org, id, number, "VoiceLink didn't assign it");
  await lowerVoicelinkChannels(org);
}

/** The stock number is the client's: its row is rented from now, and it's no longer remembered as free. */
const takeStock = (
  org: string,
  id: string,
  didId: string,
  log: (tx: Tx) => Promise<unknown>,
) =>
  withOrg(org, async (tx) => {
    const [mark] = await markAssigned(tx, id);
    if (mark) {
      await tx
        .delete(voicelinkFreedDids)
        .where(eq(voicelinkFreedDids.didId, didId));
      await log(tx);
    }
    return Boolean(mark);
  });

/**
 * A number from our stock: nothing is bought. A pending row, a free channel checked before anything is charged, the
 * first month from credits, then the channel and the number go to the client. A definite failure refunds; an answer
 * that isn't clear stays pending for the daily job (settleStock).
 */
async function buyStock(
  scope: OrgScope,
  account: Account,
  picked: Picked,
  holder: string | undefined,
): Promise<{ error?: string }> {
  const org = scope.organizationId;
  const { number, didId } = picked;
  const row = await reserve(org, account, picked, true);
  if ("error" in row) return row;
  const channel = await channelFree(org, account);
  if (channel !== "yes") {
    await dropRow(org, row.id);
    return channel === "no" ? NO_CHANNEL : DOWN;
  }
  const poor = await charge(scope, row.id, picked);
  if (poor) return poor;
  const given = !(await makeRoom(org, account, row.id))
    ? "refused" // nothing was assigned yet
    : holder === account.clientId
      ? "assigned"
      : await assignDid(didId, account.clientId, holder !== undefined);
  if (given === "refused") {
    await undoStock(org, row.id, number);
    return {
      error: `VoiceLink couldn't give you ${number}, so your credits were refunded. Try again in a minute.`,
    };
  }
  const confirming = {
    error: `We're confirming ${number} with VoiceLink. It's set up here once VoiceLink confirms it, or your credits are refunded if it didn't go through.`,
  };
  if (given === "unknown") return confirming;
  const taken = await takeStock(org, row.id, didId, async (tx) => {
    await tx
      .update(telephonyAccounts)
      .set({ pickedDidId: null, pickedNumber: null, updatedAt: new Date() })
      .where(eq(telephonyAccounts.id, account.id));
    await audit(
      tx,
      scope,
      "telephony.number_bought",
      row.id,
      { number, paise: picked.paise, provider: "voicelink", stock: true },
      "workspace",
    );
  });
  if (!taken) return confirming; // no longer pending: the daily job settled it meanwhile
  return wireVoicelink(org, account, {
    id: row.id,
    number,
    didId,
    stock: true,
  });
}

/**
 * A stock purchase left pending. There's no purchase to prove, only where the number is: on the client, it's set up;
 * on no client or another one, refunded. When VoiceLink's lists show neither, the assignment is sent again (success
 * proves it). Otherwise it waits: a number that may have been assigned is never refunded, only flagged after 3 days.
 */
async function settleStock(
  org: string,
  account: Account,
  number: { id: string; number: string; didId: string },
  overdue: boolean,
): Promise<"settled" | "skipped"> {
  const { id, didId } = number;
  const [charged] = await withOrg(org, (tx) =>
    tx
      .select({ id: creditEntries.id })
      .from(creditEntries)
      .where(eq(creditEntries.key, `number_purchase:${id}`)),
  );
  // A crash before the charge: nothing was paid, so nothing was assigned.
  const where = charged
    ? await stockWhereabouts(didId, account.clientId)
    : "free";
  if (where === "free" || where === "elsewhere") {
    await undoStock(org, id, number.number);
    return "settled";
  }
  const ours =
    where === "ours" ||
    (where === "unclear" &&
      (await makeRoom(org, account, id)) &&
      (await assignDid(didId, account.clientId, true)) === "assigned");
  if (!ours) {
    if (overdue)
      console.error(
        `The VoiceLink stock number ${masked(number.number)} (workspace ${org}, client ${account.clientId}) is still unconfirmed after 3 days and stays pending. In VoiceLink's panel, assign it to that client, or unassign it so the next run refunds.`,
      );
    return "skipped";
  }
  const taken = await takeStock(org, id, didId, (tx) =>
    systemAudit(tx, org, "telephony.number_bought", id, {
      number: number.number,
      settledLater: true,
      stock: true,
    }),
  );
  if (taken) await wireVoicelink(org, account, { ...number, stock: true });
  return "settled";
}

const clearPick = (org: string, accountId: string) =>
  withOrg(org, (tx) =>
    tx
      .update(telephonyAccounts)
      .set({ pickedDidId: null, pickedNumber: null, updatedAt: new Date() })
      .where(eq(telephonyAccounts.id, accountId)),
  );

/**
 * Raises the client's channels to match its numbers and maps the DID to the client as assigned, then the number is
 * live. Both steps set absolute state, so repeating them ("Retry setup") is safe.
 */
export async function wireVoicelink(
  org: string,
  account: { id: string; clientId: string },
  number: {
    id: string;
    number: string;
    didId: string | null;
    stock?: boolean; // from our stock: already given to the client (assignDid), so not mapped again
  },
): Promise<{ error?: string }> {
  const failed = {
    error: `${number.number} is yours, but VoiceLink couldn't finish connecting it. Use Retry setup in a minute.`,
  };
  const didId = number.didId ?? (await purchasedDidId(number.number));
  if (!didId) return failed;
  const pool = await getProfile();
  // An unlimited account has no channels to count; a limited one gets one per number, taken from the pool.
  if (!pool?.unlimited) {
    const channels = await setChannels(org, account);
    if (!channels) return failed;
  }
  if (!number.stock && !(await mapDid(didId, account.clientId))) return failed;
  // Skipped while the runtime's address isn't configured (the dashboard says so); "Retry setup" does it later.
  const urls = workspaceUrls(org);
  if (
    urls &&
    !(await ensureRouting({
      clientId: account.clientId,
      botName: `Voice agent (ws ${org.replace(/-/g, "").slice(0, 8)})`,
      didId,
      didNumber: number.number,
      wsUrl: urls.ws,
      webhookUrl: urls.webhook,
    }))
  )
    return failed;
  await withOrg(org, (tx) =>
    tx
      .update(phoneNumbers)
      .set({ status: "active", voicelinkDidId: didId, assignedAt: new Date() })
      .where(
        and(
          eq(phoneNumbers.id, number.id),
          eq(phoneNumbers.status, "setup_failed"),
        ),
      ),
  );
  return {};
}

/** The account's live numbers, plus the row `including` (one being set up). */
async function liveNumbers(org: string, accountId: string, including?: string) {
  const [{ count }] = await withOrg(org, (tx) =>
    tx
      .select({ count: sql<number>`count(*)::int` })
      .from(phoneNumbers)
      .where(
        and(
          eq(phoneNumbers.accountId, accountId),
          or(
            inArray(phoneNumbers.status, ["active", "setup_failed"]),
            including ? eq(phoneNumbers.id, including) : undefined,
          ),
        ),
      ),
  );
  return count;
}

/** Sets the client's channels to one per live number (absolute), sending its name as VoiceLink's update asks. */
async function setChannels(
  org: string,
  account: { id: string; clientId: string },
  including?: string,
) {
  const count = await liveNumbers(org, account.id, including);
  const [who] = await withOrg(org, (tx) =>
    tx
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, org)),
  );
  return setClientChannels(account.clientId, count, nameParts(who?.name));
}

/**
 * After a number is given back, lowers the client's channels to the numbers it still has (never below 0), so the
 * channel returns to our pool. Best effort and absolute: the next give-back or setup sets it right again.
 */
export async function lowerVoicelinkChannels(org: string) {
  const account = await voicelinkAccount(org);
  if (!account || (await getProfile())?.unlimited) return;
  if (!(await setChannels(org, account)))
    console.warn(`VoiceLink channels not lowered for workspace ${org}.`);
}

/** "Retry setup" for a VoiceLink number that's bought but not connected yet. */
export async function retryVoicelinkSetup(
  org: string,
  number: {
    id: string;
    number: string;
    didId: string | null;
    stock: boolean;
  },
) {
  const account = await voicelinkAccount(org);
  if (!account) return { error: "This number doesn't need setting up." };
  return wireVoicelink(org, account, number);
}

/**
 * A VoiceLink purchase left pending (a crash, or a confirm that didn't answer): if the reseller owns the number it's
 * set up (it was paid for); if not, what was spent is refunded (once). While VoiceLink can't say it waits, for at
 * most 3 days, then refunds and tells the admin to check VoiceLink's panel.
 */
export async function settleVoicelinkPending(
  org: string,
  id: string,
  number: string,
  overdue: boolean,
): Promise<"settled" | "skipped"> {
  const account = await voicelinkAccount(org);
  if (!account) return "skipped";
  const [row] = await withOrg(org, (tx) =>
    tx
      .select({
        stock: phoneNumbers.voicelinkStock,
        didId: phoneNumbers.voicelinkDidId,
      })
      .from(phoneNumbers)
      .where(eq(phoneNumbers.id, id)),
  );
  if (row?.stock)
    return settleStock(
      org,
      account,
      { id, number, didId: row.didId! },
      overdue,
    );
  const didId = await purchasedDidId(number);
  if (didId === undefined && !overdue) return "skipped";
  if (!didId) {
    await freePending(
      org,
      id,
      number,
      "VoiceLink didn't complete the purchase",
    );
    if (didId === undefined)
      console.error(
        `Refunded the VoiceLink purchase of ${masked(number)} (workspace ${org}) after 3 days without VoiceLink confirming it. Check the number in VoiceLink's panel.`,
      );
    return "settled";
  }
  const marked = await withOrg(org, async (tx) => {
    const [row] = await markAssigned(tx, id);
    if (row)
      await systemAudit(tx, org, "telephony.number_bought", id, {
        number,
        settledLater: true,
      });
    return Boolean(row);
  });
  if (marked) await wireVoicelink(org, account, { id, number, didId });
  return "settled";
}

/** The workspace's VoiceLink account and numbers, for the Phone numbers page. */
export function getVoicelinkLine(scope: OrgScope) {
  return withOrg(scope.organizationId, async (tx) => {
    const [account] = await tx
      .select({
        kycStatus: telephonyAccounts.kycStatus,
        kycStep: telephonyAccounts.kycStep,
        email: telephonyAccounts.accountEmail,
        pickedNumber: telephonyAccounts.pickedNumber,
      })
      .from(telephonyAccounts)
      .where(eq(telephonyAccounts.provider, "voicelink"));
    const numbers = await tx
      .select({
        id: phoneNumbers.id,
        number: phoneNumbers.number,
        agent: agents.name,
        managed: phoneNumbers.managed, // false: assigned on VoiceLink by the platform, no rent
        status: phoneNumbers.status,
        monthlyPaise: phoneNumbers.monthlyPaise,
        paidThrough: phoneNumbers.paidThrough,
      })
      .from(phoneNumbers)
      .leftJoin(agents, eq(agents.id, phoneNumbers.agentId))
      .where(eq(phoneNumbers.provider, "voicelink"))
      .orderBy(asc(phoneNumbers.number));
    // The platform's own fallback address is never shown to a workspace.
    const handled =
      !!account?.email && account.email === fallbackEmail(scope.organizationId);
    return {
      account: account
        ? { ...account, email: handled ? null : account.email, handled }
        : null,
      numbers,
    };
  });
}
