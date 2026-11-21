import { PlusIcon } from "lucide-react";

import { ButtonLink } from "@/components/button-link";

/** Opens the builder's first step; the agent is created when the user describes it. */
export function CreateAgentLink({
  variant = "default",
}: {
  variant?: "default" | "outline";
}) {
  return (
    <ButtonLink href="/agents/new" variant={variant}>
      <PlusIcon aria-hidden />
      Create agent
    </ButtonLink>
  );
}
