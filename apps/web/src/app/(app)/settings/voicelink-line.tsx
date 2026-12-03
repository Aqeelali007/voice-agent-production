import {
  releaseManagedNumberAction,
  retryNumberSetupAction,
} from "@/app/(app)/settings/actions";
import { SettingsCard } from "@/app/(app)/settings/settings-card";
import {
  BuyVoicelink,
  CheckNow,
  KycWizard,
  RefreshNumbers,
  VoicelinkPicker,
} from "@/app/(app)/settings/voicelink-forms";
import { ConfirmButton } from "@/components/confirm-button";
import { Badge } from "@/components/ui/badge";
import { formatPaise } from "@/lib/credits";
import { creditBalance } from "@/server/billing/credits";
import {
  checkVoicelinkKyc,
  getVoicelinkLine,
  pickedPrice,
  voicelinkProblem,
} from "@/server/telephony/voicelink-numbers";
import { syncVoicelinkNumbers } from "@/server/telephony/voicelink-sync";
import { requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

const KYC = {
  none: ["outline", "Not verified"],
  pending: ["warning", "Pending"],
  failed: ["destructive", "Rejected"],
  completed: ["success", "Verified"],
} as const;

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" });

/**
 * The VoiceLink way to get a number (beside Vobiz's): browse VoiceLink's whole inventory and pick one, verify (KYC, in
 * our app, run by VoiceLink), then it's bought from credits. Checks the KYC status on each visit while it's pending.
 */
export async function VoicelinkLine() {
  const scope = await requireOrg();
  const manager = canManage(scope);
  const problem = voicelinkProblem();
  // The numbers assigned on VoiceLink are read on every visit, before they're listed.
  const synced =
    manager && !problem ? await syncVoicelinkNumbers(scope) : undefined;
  const line = await getVoicelinkLine(scope);
  const account = line.account;
  const verified = account?.kycStatus === "completed";
  const live =
    account && !verified && manager && !problem
      ? await checkVoicelinkKyc(scope)
      : undefined;
  const status =
    live?.status === "completed"
      ? "completed"
      : (live?.status ?? account?.kycStatus ?? "none");
  const done = status === "completed";
  const price =
    done && account?.pickedNumber && manager && !problem
      ? await pickedPrice(scope)
      : undefined;
  const balance = price ? await creditBalance(scope) : 0;
  const gone = done && account?.pickedNumber && price === undefined;
  const pick = account?.pickedNumber;

  return (
    <>
      <SettingsCard
        title="VoiceLink numbers"
        description="Put an agent on a number from the agent's Answer calls tab."
      >
        {synced?.error && <p role="note">{synced.error}</p>}
        {line.numbers.length === 0 ? (
          <p>
            <strong className="font-medium">No numbers assigned yet.</strong>{" "}
            {manager
              ? "Buy a number under Get a number from VoiceLink below."
              : "Ask the workspace's owners or admins to buy a number."}
          </p>
        ) : (
          <>
            {!done && (
              <p role="note">
                Calls start once VoiceLink has verified this workspace (KYC).
              </p>
            )}
            <ul className="grid divide-y rounded-lg border">
              {line.numbers.map((n) => (
                <li
                  key={n.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                >
                  <div className="grid min-w-0 gap-0.5">
                    <span
                      id={`number-${n.id}`}
                      className="flex items-center gap-2 font-mono"
                    >
                      {n.number}
                      <Badge variant="outline">VoiceLink</Badge>
                      {!n.managed && n.status !== "active" && (
                        <Badge variant="warning">
                          {n.status === "pending"
                            ? "Needs a call channel"
                            : "Needs setup"}
                        </Badge>
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {!n.managed
                        ? `${
                            n.status === "active"
                              ? n.agent
                                ? `Answered by ${n.agent}.`
                                : "No agent on it."
                              : n.status === "pending"
                                ? "It can't take calls until the platform has a free call channel for it."
                                : "It can't take calls until its call setup finishes."
                          } Assigned and managed by the platform: no monthly rent.`
                        : n.status === "active"
                          ? `${n.agent ? `Answered by ${n.agent}` : "No agent on it"}. Renews ${n.paidThrough ? DATE.format(n.paidThrough) : "soon"} for ${formatPaise(n.monthlyPaise ?? 0)}.`
                          : n.status === "setup_failed"
                            ? "Yours, but not connected yet: it can't take calls until setup finishes."
                            : n.status === "releasing"
                              ? "Given back: it no longer takes calls."
                              : "Buying… confirming with VoiceLink: it's set up here, or your credits are refunded if VoiceLink didn't give it."}
                    </span>
                  </div>
                  {manager &&
                    !n.managed &&
                    n.status !== "active" &&
                    !problem && (
                      <RefreshNumbers
                        label="Retry setup"
                        describedBy={`number-${n.id}`}
                      />
                    )}
                  {manager &&
                    n.managed &&
                    (n.status === "active" || n.status === "setup_failed") && (
                      <div className="flex flex-wrap gap-2">
                        {n.status === "setup_failed" && (
                          <ConfirmButton
                            label="Retry setup"
                            variant="default"
                            warning={`Asks VoiceLink again to connect ${n.number}. Nothing is charged.`}
                            confirmLabel="Retry setup"
                            pendingLabel="Connecting…"
                            describedBy={`number-${n.id}`}
                            action={retryNumberSetupAction.bind(null, n.id)}
                          />
                        )}
                        <ConfirmButton
                          label="Give back"
                          warning={`${n.number} stops working at once and is no longer yours. The rest of this month isn't refunded.`}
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
          </>
        )}
        {manager && !problem && account && <RefreshNumbers />}
      </SettingsCard>

      <SettingsCard
        title="Get a number from VoiceLink"
        description="Choose from VoiceLink's numbers and pay for it from your credits. We open a VoiceLink account for this workspace."
        badge={
          account ? (
            <Badge variant={KYC[status][0]}>{KYC[status][1]}</Badge>
          ) : undefined
        }
      >
        {problem && <p role="note">{problem}</p>}
        {!manager && (
          <p>The workspace&apos;s owners and admins can get a number.</p>
        )}
        {manager && !problem && (
          <>
            {account && !done && (
              <p role="note">
                {account.handled
                  ? "We'll handle the VoiceLink email verification for you."
                  : `Verify your email: check your email from VoiceLink${account.email ? ` (sent to ${account.email})` : ""} and click verify.`}
              </p>
            )}
            {pick && (
              <p>
                Your pick: <span className="font-mono">{pick}</span>.{" "}
                {done
                  ? ""
                  : "Complete KYC to get this number. Nothing is charged until you're verified."}
              </p>
            )}
            {account && !done && (
              <>
                <KycWizard
                  step={account.kycStep}
                  rejected={status === "failed"}
                  live={
                    live && {
                      step: live.step,
                      pan: live.pan,
                      aadhaar: live.aadhaar,
                      gst: live.gst,
                      photoPending: live.photoPending,
                    }
                  }
                />
                <div className="flex flex-wrap items-center gap-3">
                  <CheckNow />
                  <span className="text-xs text-muted-foreground">
                    We also check every time you open this page.
                  </span>
                </div>
              </>
            )}
            {done && pick && price && (
              <BuyVoicelink
                number={pick}
                paise={price}
                balancePaise={balance}
              />
            )}
            {done && pick && price === null && (
              <p role="note">
                VoiceLink couldn&apos;t be reached to check {pick}. Reload in a
                minute.
              </p>
            )}
            {gone && (
              <p role="note">
                {pick} is no longer available. Pick another below.
              </p>
            )}
            {(!pick || gone) && <VoicelinkPicker />}
            {pick && !gone && (
              <details>
                <summary className="cursor-pointer text-sm font-medium">
                  Pick a different number
                </summary>
                <div className="mt-3">
                  <VoicelinkPicker />
                </div>
              </details>
            )}
          </>
        )}
      </SettingsCard>
    </>
  );
}
