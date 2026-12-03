import { CheckIcon, HashIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { PhoneLine } from "@/app/(app)/settings/phone-line";
import { SettingsCard } from "@/app/(app)/settings/settings-card";
import { VoicelinkLine } from "@/app/(app)/settings/voicelink-line";
import { PageBody, PageHeader } from "@/components/page";
import { ListSkeleton } from "@/components/page-skeleton";

export const metadata: Metadata = { title: "Phone numbers" };

// Only what the code enforces: buyNumber needs completed KYC, placeCall a manager's consent confirmation, and the
// voice runtime's AI_DISCLOSURE_RULE (services/voice/voice/prompts.py) is in every call's instructions.
const COMPLIANCE = [
  "Your workspace is verified (KYC, with Vobiz or VoiceLink) before you can rent a number from us.",
  "Your agents call someone only after an owner or admin confirms that person's consent to be called.",
  "Your agents are told never to claim to be human, and to say they're an AI when a caller asks.",
];

/** The workspace's numbers and how to get one: the only place for them (Settings and the agents link here). */
export default function NumbersPage() {
  return (
    <>
      <PageHeader
        title="Phone numbers"
        description="The numbers your agents answer and call from."
        icon={HashIcon}
      />
      <PageBody>
        <div className="flex w-full max-w-4xl min-w-0 flex-col gap-4">
          <Suspense fallback={<ListSkeleton label="Loading numbers" />}>
            <PhoneLine />
          </Suspense>
          <Suspense
            fallback={<ListSkeleton label="Loading VoiceLink numbers" />}
          >
            <VoicelinkLine />
          </Suspense>
          <SettingsCard
            title="Staying compliant"
            description="Rules every workspace's calls follow."
          >
            <ul className="grid gap-2.5 text-muted-foreground">
              {COMPLIANCE.map((line) => (
                <li key={line} className="flex gap-2 leading-5">
                  <CheckIcon
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground/70"
                  />
                  {line}
                </li>
              ))}
            </ul>
          </SettingsCard>
        </div>
      </PageBody>
    </>
  );
}
