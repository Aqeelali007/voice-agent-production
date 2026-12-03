import {
  ArrowRightIcon,
  CheckIcon,
  LoaderCircleIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";

import {
  CALL_SESSION_STATES,
  CallSessionState,
} from "@/components/call-session-state";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AGENT_STATUSES } from "@/server/agents/lifecycle";

import { UiKitSection } from "./ui-kit-section";

export function UiKitExamples() {
  return (
    <>
      <UiKitSection
        title="Buttons"
        description="One compact control scale. Every variant supports disabled, focus and keyboard states; motion respects user preferences."
      >
        <Card>
          <CardContent className="flex flex-wrap items-center gap-2">
            <Button>
              <PlusIcon aria-hidden />
              Primary
            </Button>
            <Button variant="secondary">
              <CheckIcon aria-hidden />
              Secondary
            </Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">
              <Trash2Icon aria-hidden />
              Destructive
            </Button>
            <Button disabled>
              <LoaderCircleIcon
                aria-hidden
                className="motion-safe:animate-spin"
              />
              Loading…
            </Button>
            <Button variant="outline" size="icon" aria-label="Continue">
              <ArrowRightIcon aria-hidden />
            </Button>
          </CardContent>
        </Card>
      </UiKitSection>

      <UiKitSection
        title="Voice-agent components"
        description="Reference states only. These examples do not create, fetch or represent live runtime data."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader className="items-start">
              <div>
                <CardTitle>Agent operational status</CardTitle>
                <CardDescription>
                  Labels and tones come directly from the lifecycle.
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {AGENT_STATUSES.map((status) => (
                <StatusBadge key={status} status={status} />
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="items-start">
              <div>
                <CardTitle>Call session state</CardTitle>
                <CardDescription>
                  The four states used by the existing test console.
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="grid gap-2 sm:grid-cols-2">
              {CALL_SESSION_STATES.map((state) => (
                <CallSessionState key={state} state={state} />
              ))}
            </CardContent>
          </Card>
        </div>
      </UiKitSection>
    </>
  );
}
