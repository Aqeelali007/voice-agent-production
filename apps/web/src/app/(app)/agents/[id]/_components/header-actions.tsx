"use client";

import { CopyIcon, CopyPlusIcon, EllipsisIcon } from "lucide-react";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";

import { duplicateAgentAction } from "@/app/(app)/agents/actions";
import { ButtonLink } from "@/components/button-link";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function EmployeeHeaderActions({ agentId }: { agentId: string }) {
  return (
    <div
      aria-label="Employee actions"
      className="grid min-w-0 w-full grid-cols-2 gap-2 sm:flex sm:w-auto"
    >
      <ButtonLink
        href={`/calls?agent=${agentId}`}
        className="w-full min-w-0 sm:w-auto"
      >
        View results
      </ButtonLink>
      <ButtonLink
        href={`/agents/${agentId}/test`}
        variant="outline"
        className="w-full min-w-0 sm:w-auto"
      >
        Rehearse
      </ButtonLink>
      <div className="flex min-w-0 items-center justify-end sm:contents">
        <MoreMenu agentId={agentId} />
      </div>
    </div>
  );
}

/** The "…" menu: copy the employee's ID, or duplicate it (as a new, offline draft). */
export function MoreMenu({ agentId }: { agentId: string }) {
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false); // shown, not only announced
  const [duplicating, startDuplicating] = useTransition();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(agentId);
      setFailed(false);
      setNotice("Employee ID copied");
    } catch {
      setFailed(true);
      setNotice(`Couldn't copy. The employee ID is ${agentId}`);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="outline" size="icon" aria-label="More actions" />
          }
        >
          <EllipsisIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={copy}>
            <CopyIcon aria-hidden />
            Copy employee ID
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={duplicating}
            onClick={() =>
              startDuplicating(async () => {
                setNotice("Duplicating…");
                setFailed(false);
                try {
                  await duplicateAgentAction(agentId); // on success it redirects to the copy
                } catch (error) {
                  unstable_rethrow(error); // that redirect
                }
                setFailed(true);
                setNotice(
                  "Couldn't duplicate this employee. Please try again.",
                );
              })
            }
          >
            <CopyPlusIcon aria-hidden />
            Duplicate
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <p role="status" className={failed ? "text-destructive" : "sr-only"}>
        {notice}
      </p>
    </>
  );
}
