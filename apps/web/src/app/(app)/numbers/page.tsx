import { HashIcon, ShieldCheckIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { PageBody, PageHeader } from "@/components/page";
import { ListSkeleton } from "@/components/page-skeleton";
import { SampleBadge } from "@/components/sample-badge";
import { SignedIn } from "@/components/signed-in";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import { CallsAtOnce, ChooseNumber } from "./choose-number";

export const metadata: Metadata = { title: "Numbers & channels" };

const COMPLIANCE = [
  "Numbers are issued in your business's name, so keep your business details up to date.",
  "Callers hear that the call may be recorded and that they're speaking with an AI employee.",
  "Numbers on your do-not-call list are never called.",
  "Outgoing calls happen only between 9 am and 9 pm, India time.",
];

export default function NumbersPage() {
  return (
    <>
      <PageHeader
        title="Numbers & channels"
        description="Phone numbers your employees call from and answer."
        icon={HashIcon}
      >
        <SampleBadge />
      </PageHeader>
      <PageBody>
        <Suspense fallback={<ListSkeleton label="Loading numbers" aside />}>
          <SignedIn>
            <div className="grid items-start gap-4 lg:grid-cols-[1fr_20rem]">
              <ChooseNumber />
              <CallsAtOnce />
            </div>
            <Card>
              <CardHeader>
                <ShieldCheckIcon aria-hidden className="size-4" />
                <CardTitle>Staying compliant</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                  {COMPLIANCE.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </SignedIn>
        </Suspense>
      </PageBody>
    </>
  );
}
