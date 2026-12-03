import {
  disconnectVobizAction,
  releaseManagedNumberAction,
  removePhoneNumberAction,
  retryNumberSetupAction,
} from "@/app/(app)/settings/actions";
import {
  AddNumberForm,
  NumberPicker,
  StartNumberSetup,
  VobizAccountForm,
} from "@/app/(app)/settings/phone-line-forms";
import { CopyButton } from "@/app/(app)/developers/quickstart";
import { ConfirmButton } from "@/components/confirm-button";
import { Badge } from "@/components/ui/badge";
import { formatPaise } from "@/lib/credits";
import { numberMonthlyPaise } from "@/env";
import { creditBalance } from "@/server/billing/credits";
import { CALL_PRICE_HELP, callPricing } from "@/server/telephony/call-minutes";
import { numbersProblem, refreshKyc } from "@/server/telephony/numbers";
import {
  getPhoneLine,
  ROUTING_HELP,
  routingReady,
  telephonyProblem,
  vobizUrls,
} from "@/server/telephony/telephony";
import { type OrgScope, requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

import { SettingsCard } from "./settings-card";

type Line = Awaited<ReturnType<typeof getPhoneLine>>;

/**
 * The workspace's phone line: a number from us (the default), or its own Vobiz account (advanced): its numbers,
 * and for its own account, what to paste into the Vobiz console.
 */
export async function PhoneLine() {
  const scope = await requireOrg();
  await refreshKyc(scope);
  const [line, ready] = await Promise.all([
    getPhoneLine(scope),
    routingReady(),
  ]);
  if (line.account?.managed) {
    const picks = canManage(scope) && line.account.kycStatus === "completed";
    const balance = picks ? await creditBalance(scope) : 0;
    return (
      <ManagedLine scope={scope} line={line} ready={ready} balance={balance} />
    );
  }
  const own = <OwnLine scope={scope} line={line} ready={ready} />;
  if (line.account) return own;
  const manager = canManage(scope);
  const note = numbersProblem();
  return (
    <>
      <SettingsCard
        title="Get a phone number"
        description="Pick an Indian number for your agents and pay for it from your credits. No Vobiz account of your own needed."
      >
        {note && <p role="note">{note}</p>}
        <p>{TERMS}</p>
        <p className="text-muted-foreground">
          We open a Vobiz account for this workspace. Vobiz then verifies you
          (KYC) on its own page and emails you at the address you sign in with.
        </p>
        {manager ? (
          <StartNumberSetup label="Get a number" disabled={Boolean(note)} />
        ) : (
          <p>The workspace&apos;s owners and admins can get a number.</p>
        )}
      </SettingsCard>
      <details className="grid gap-4">
        <summary className="cursor-pointer text-sm font-medium">
          I have my own Vobiz account
        </summary>
        <div className="mt-4 flex flex-col gap-4">{own}</div>
      </details>
    </>
  );
}

const TERMS =
  "Your workspace is verified with Vobiz (KYC). The number stays ours and is rented to you monthly from your credits; it stops working (no longer yours) if your credits can't cover the rent on the renewal date.";

const KYC = {
  none: ["outline", "Not verified"],
  pending: ["warning", "Verification pending"],
  failed: ["destructive", "Verification didn't go through"],
  completed: ["success", "Verified"],
} as const;

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" });

/** A line from us: Vobiz's verification, the numbers rented from credits, and renting another. */
function ManagedLine({
  scope,
  line: { account, numbers },
  ready,
  balance,
}: {
  scope: OrgScope;
  line: Line;
  ready: boolean;
  balance: number;
}) {
  const manager = canManage(scope);
  const kyc = account!.kycStatus;
  const verified = kyc === "completed";
  const note = numbersProblem();
  return (
    <>
      <SettingsCard
        title="Phone line"
        description="Numbers from us, through a Vobiz account we opened for this workspace."
        badge={<Badge variant={KYC[kyc][0]}>{KYC[kyc][1]}</Badge>}
        footer={
          manager && numbers.length === 0 ? (
            <>
              <span className="min-w-0 flex-1 text-xs">
                Rather use your own Vobiz account? Disconnect this one first.
              </span>
              <ConfirmButton
                label="Disconnect"
                warning="This workspace's verification with Vobiz is forgotten here, so you can connect your own Vobiz account instead. To get a number from us later, you'd verify again."
                confirmLabel="Disconnect"
                pendingLabel="Disconnecting…"
                action={disconnectVobizAction}
              />
            </>
          ) : undefined
        }
      >
        {note && <p role="note">{note}</p>}
        {!ready && <p role="note">{ROUTING_HELP}</p>}
        <p>{TERMS}</p>
        <p>{callPricing()?.text ?? CALL_PRICE_HELP}</p>
        {!verified &&
          (manager ? (
            <>
              <p className="text-muted-foreground">
                {kyc === "failed"
                  ? "Vobiz couldn't verify you. Start again; Vobiz explains what it needs on its page."
                  : "Finish verifying with Vobiz (KYC, on its own page). It emails you at the address you sign in with."}
              </p>
              <StartNumberSetup
                label={
                  kyc === "failed"
                    ? "Try verification again"
                    : "Continue verification"
                }
                disabled={Boolean(note)}
              />
            </>
          ) : (
            <p>The workspace&apos;s owners and admins finish verification.</p>
          ))}
      </SettingsCard>

      <SettingsCard
        title="Phone numbers"
        description="Put an agent on a number from the agent's Answer calls tab."
      >
        {numbers.length === 0 ? (
          <p className="text-muted-foreground">No numbers yet.</p>
        ) : (
          <ul className="grid divide-y rounded-lg border">
            {numbers.map((n) => (
              <li
                key={n.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
              >
                <div className="grid min-w-0 gap-0.5">
                  <span id={`number-${n.id}`} className="font-mono">
                    {n.number}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {n.status === "active"
                      ? `${n.agent ? `Answered by ${n.agent}` : "No agent on it"}. Renews ${n.paidThrough ? DATE.format(n.paidThrough) : "soon"} for ${formatPaise(n.monthlyPaise ?? 0)}.`
                      : n.status === "setup_failed"
                        ? "Yours, but not connected yet: it can't take calls until setup finishes."
                        : n.status === "releasing"
                          ? "Given back: it no longer takes calls."
                          : "Confirming the number with Vobiz: within a few days it's set up here or your credits are refunded."}
                  </span>
                </div>
                {manager &&
                  (n.status === "active" || n.status === "setup_failed") && (
                    <div className="flex flex-wrap gap-2">
                      {n.status === "setup_failed" && (
                        <ConfirmButton
                          label="Retry setup"
                          variant="default"
                          warning={`Asks Vobiz again to connect ${n.number} to your agents. Nothing is charged.`}
                          confirmLabel="Retry setup"
                          pendingLabel="Connecting…"
                          describedBy={`number-${n.id}`}
                          action={retryNumberSetupAction.bind(null, n.id)}
                        />
                      )}
                      <ConfirmButton
                        label="Give back"
                        warning={`${n.number} stops working at once: calls to it hang up and it's no longer yours. It goes back to our pool and may be rented by someone else; you can pick it again later only if it's still available. The rest of this month isn't refunded.`}
                        confirmLabel="Give back number"
                        pendingLabel="Giving back…"
                        describedBy={`number-${n.id}`}
                        action={releaseManagedNumberAction.bind(null, n.id)}
                      />
                    </div>
                  )}
              </li>
            ))}
          </ul>
        )}
        {manager && verified && !note && (
          <NumberPicker
            balancePaise={balance}
            monthlyPaise={numberMonthlyPaise()!}
          />
        )}
      </SettingsCard>
    </>
  );
}

/** The workspace's own Vobiz account and numbers, and what to paste into the Vobiz console. */
function OwnLine({
  scope,
  line: { account, numbers },
  ready,
}: {
  scope: OrgScope;
  line: Line;
  ready: boolean;
}) {
  const manager = canManage(scope);
  const problem = telephonyProblem();
  const urls = vobizUrls();

  return (
    <>
      <SettingsCard
        title="Phone line (Vobiz)"
        description="Your own Vobiz account brings calls to your numbers; each number is answered by the agent you put on it."
        badge={
          <Badge variant={account ? "success" : "outline"}>
            {account ? "Connected" : "Not connected"}
          </Badge>
        }
        footer={
          manager && account ? (
            <>
              <span className="min-w-0 flex-1 text-xs">
                Disconnecting removes the saved token and the numbers below.
              </span>
              <ConfirmButton
                label="Disconnect"
                warning="Calls to your numbers stop reaching your agents, and the numbers are removed here. Your Vobiz account itself isn't changed."
                confirmLabel="Disconnect Vobiz"
                pendingLabel="Disconnecting…"
                action={disconnectVobizAction}
              />
            </>
          ) : undefined
        }
      >
        {problem && <p role="note">{problem}</p>}
        {!ready && <p role="note">{ROUTING_HELP}</p>}
        {manager ? (
          <VobizAccountForm authId={account?.authId ?? null} />
        ) : (
          <p>
            {account
              ? "Connected. The workspace's owners and admins manage it."
              : "Not connected. The workspace's owners and admins can connect it."}
          </p>
        )}
      </SettingsCard>

      <SettingsCard
        title="Phone numbers"
        description="Numbers from your Vobiz account. Put an agent on one from the agent's Answer calls tab."
      >
        {numbers.length === 0 ? (
          <p className="text-muted-foreground">No numbers yet.</p>
        ) : (
          <ul className="grid divide-y rounded-lg border">
            {numbers.map((n) => (
              <li
                key={n.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
              >
                <div className="grid min-w-0 gap-0.5">
                  <span id={`number-${n.id}`} className="font-mono">
                    {n.number}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {n.agent ? `Answered by ${n.agent}` : "No agent on it"}
                  </span>
                </div>
                {manager && (
                  <ConfirmButton
                    label="Remove"
                    warning={`Calls to ${n.number} stop reaching your agents.`}
                    confirmLabel="Remove number"
                    pendingLabel="Removing…"
                    describedBy={`number-${n.id}`}
                    action={removePhoneNumberAction.bind(null, n.id)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        {manager && account && <AddNumberForm />}
      </SettingsCard>

      <SettingsCard
        title="Set up Vobiz"
        description="Once, in the Vobiz console, so calls to your numbers reach this workspace."
      >
        {urls ? (
          <dl className="grid gap-3">
            {[
              ["Answer URL (method POST)", urls.answer],
              ["Hangup URL (method POST)", urls.hangup],
            ].map(([label, url]) => (
              <div key={label} className="grid min-w-0 gap-1">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="flex min-w-0 flex-wrap items-center gap-2">
                  <code className="min-w-0 break-all font-mono text-xs">
                    {url}
                  </code>
                  <CopyButton text={url!} label={`Copy the ${label}`} />
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p role="note">
            The addresses appear here once PUBLIC_BASE_URL (the dashboard&apos;s
            public https address) is set in the repo&apos;s .env.
          </p>
        )}
        <ol className="grid list-decimal gap-1.5 pl-5">
          <li>In the Vobiz console, create an Application.</li>
          <li>
            Set its Answer URL and Hangup URL to the addresses above, both with
            method POST.
          </li>
          <li>Attach your number to that Application.</li>
          <li>
            Connect your Auth ID and Auth Token above, add the number, and put
            an agent on it from the agent&apos;s Answer calls tab.
          </li>
          <li>
            Incoming calls need a paid Vobiz account: trial accounts can only
            make calls.
          </li>
        </ol>
      </SettingsCard>
    </>
  );
}
