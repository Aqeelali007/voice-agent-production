import type { Metadata } from "next";
import { Suspense } from "react";

import { AddVoiceForm } from "@/app/voices/add-voice-form";
import {
  AccountVoices,
  SavedVoices,
  VoiceListSkeleton,
} from "@/app/voices/cartesia-voices";
import { SarvamVoices } from "@/app/voices/sarvam-voices";
import { PageBody, PageHeader } from "@/components/page";
import { Section } from "@/components/section";
import { SARVAM_LANGUAGES, SARVAM_VOICES } from "@/server/voice-library/sarvam";

export const metadata: Metadata = { title: "Voices" };

export default function VoicesPage() {
  return (
    <>
      <PageHeader title="Voices" />
      <PageBody>
        <div className="mx-auto grid w-full max-w-3xl gap-8">
          <Section
            title="Your Cartesia voices"
            description="Voices you cloned in Cartesia. Add them here and any agent can use them."
          >
            <Suspense
              fallback={<VoiceListSkeleton label="Loading your voices" />}
            >
              <SavedVoices />
            </Suspense>
            <AddVoiceForm />
            <h3 className="font-medium">From your Cartesia account</h3>
            <Suspense
              fallback={
                <VoiceListSkeleton label="Loading your Cartesia account" />
              }
            >
              <AccountVoices />
            </Suspense>
          </Section>
          <Section
            title="Sarvam voices"
            description="Stock voices. Personas are made for one language; Bulbul v3 speakers work in every language."
          >
            <SarvamVoices voices={SARVAM_VOICES} languages={SARVAM_LANGUAGES} />
          </Section>
        </div>
      </PageBody>
    </>
  );
}
