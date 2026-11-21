import { ExampleFlows } from "@/components/landing/example-flows";
import { Hero, SiteHeader } from "@/components/landing/hero";
import {
  Capabilities,
  FinalCta,
  HowItWorks,
  LandingSection,
  LanguagesAndVoices,
  Security,
  SiteFooter,
} from "@/components/landing/sections";

/** The public home page. Its calls to action lead to sign-in (via /dashboard) for signed-out visitors. */
export default function HomePage() {
  return (
    <div className="flex min-h-svh flex-col bg-background">
      <SiteHeader />
      <main className="flex-1">
        <Hero />
        <LandingSection
          id="how-it-works"
          eyebrow="How it works"
          title="From a description to a working agent"
          description="No prompts, no JSON, no telephony setup. You describe; the builder designs; you stay in control of what goes live."
        >
          <HowItWorks />
        </LandingSection>
        <LandingSection
          id="examples"
          eyebrow="Examples"
          title="A call flow designed for your business"
          description="Each agent gets its own flow, built from what you tell the builder and the documents you share. Pick a business and a branch to see one."
        >
          <ExampleFlows />
        </LandingSection>
        <LandingSection
          id="capabilities"
          eyebrow="Capabilities"
          title="More than a chatbot with a voice"
          description="Your agent follows the flow you approved, uses your knowledge and systems, and knows its limits."
        >
          <Capabilities />
        </LandingSection>
        <LandingSection
          id="languages"
          eyebrow="Languages and voices"
          title="Talks the way your callers talk"
          description="Built for Indian businesses: everyday spoken language, not textbook translations."
        >
          <LanguagesAndVoices />
        </LandingSection>
        <LandingSection
          id="security"
          eyebrow="Security and reliability"
          title="Built for real customer calls"
          description="Your customers' data and your business systems are protected by design, not by promise."
        >
          <Security />
        </LandingSection>
        <div className="mx-auto max-w-6xl px-4 py-16 md:py-20">
          <FinalCta />
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
