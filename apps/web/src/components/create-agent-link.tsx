import { PlusIcon } from "lucide-react";

import { ButtonLink } from "@/components/button-link";

/** Opens the first of the three steps that make an agent. It's created at the end of the last one. */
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
