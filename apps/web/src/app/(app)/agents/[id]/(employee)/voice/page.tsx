import { TIME_ZONES } from "@voice/agent-config";
import { PencilRulerIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { GetOnlineHint } from "@/app/(app)/agents/[id]/_components/get-online-hint";
import { VoiceForm } from "@/app/(app)/agents/[id]/voice/voice-form";
import { PageBody } from "@/components/page";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { getAgent } from "@/server/agents/agents";
import { requireOrg } from "@/server/tenancy";
import { ownCartesiaVoices } from "@/server/voice-library/cartesia";
import { SARVAM_VOICES } from "@/server/voice-library/sarvam";

export const metadata: Metadata = { title: "Voice" };

export default function VoicePage({ params }: PageProps<"/agents/[id]/voice">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading voice settings"
          className="m-4 h-96 max-w-2xl rounded-xl md:m-6"
        />
      }
    >
      <Voice params={params} />
    </Suspense>
  );
}

async function Voice({
  params,
}: Pick<PageProps<"/agents/[id]/voice">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const found = await getAgent(await requireOrg(), parsed.data);
  if (!found) notFound();
  const { spec } = found;

  return (
    <>
      <PageBody>
        <GetOnlineHint agentId={id} part="voice" />
        {spec ? (
          <VoiceForm
            agentId={id}
            languages={spec.languages}
            voice={spec.voice}
            speech={spec.speech}
            callLimit={spec.call_limit}
            handoff={spec.handoff}
            part="voice"
            voices={[...ownCartesiaVoices(), ...SARVAM_VOICES]}
            timeZones={TIME_ZONES}
          />
        ) : (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PencilRulerIcon />
              </EmptyMedia>
              <EmptyTitle>Not designed yet</EmptyTitle>
              <EmptyDescription>
                Generate the agent with the builder first; it picks a voice for
                the agent&apos;s language, which you can change here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </PageBody>
    </>
  );
}
