"use client";

import {
  CopyIcon,
  CopyPlusIcon,
  EllipsisIcon,
  MonitorSpeakerIcon,
  PhoneIcon,
} from "lucide-react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";

import { duplicateAgentAction } from "@/app/(app)/agents/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** "Test call": talk to the draft in the browser (the Test page). Calling a phone needs a phone line, which doesn't exist yet. */
export function TestCallDialog({ agentId }: { agentId: string }) {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" />}>
        <PhoneIcon aria-hidden />
        Test call
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Test call</DialogTitle>
          <DialogDescription>
            Talk to the current draft the way a caller would.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Link
            href={`/agents/${agentId}/test`}
            className="flex items-start gap-3 rounded-lg border p-3 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <MonitorSpeakerIcon aria-hidden className="mt-0.5 size-4" />
            <span className="grid gap-0.5">
              <span className="font-medium">Talk here in the browser</span>
              <span className="text-muted-foreground">
                Speak or type with your microphone on the Test page.
              </span>
            </span>
          </Link>
          <div
            aria-disabled
            className="flex items-start gap-3 rounded-lg border border-dashed p-3 text-muted-foreground"
          >
            <PhoneIcon aria-hidden className="mt-0.5 size-4" />
            <span className="grid gap-0.5">
              <span className="font-medium">Call my phone</span>
              <span>Not available yet: no phone line is connected.</span>
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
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
                setNotice("Couldn't duplicate this employee. Please try again.");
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
