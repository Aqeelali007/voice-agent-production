"use client";

import type { NodeType, WorkflowNode } from "@voice/agent-config";
import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import {
  BookOpenIcon,
  CheckCheckIcon,
  ClipboardListIcon,
  FileTextIcon,
  GitBranchIcon,
  GitForkIcon,
  GlobeIcon,
  HandIcon,
  IdCardIcon,
  type LucideIcon,
  MessageSquareIcon,
  PhoneIncomingIcon,
  PhoneOffIcon,
  RotateCcwIcon,
  SparklesIcon,
  SplitIcon,
  TriangleAlertIcon,
  UserRoundIcon,
  WrenchIcon,
} from "lucide-react";

import { NODE_TYPE_LABELS } from "@/lib/flow/ops";
import { cn } from "@/lib/utils";

export const STEP_ICONS: Record<NodeType, LucideIcon> = {
  call_start: PhoneIncomingIcon,
  greeting: HandIcon,
  customer_identification: IdCardIcon,
  user_input: MessageSquareIcon,
  intent_classification: SplitIcon,
  information_collection: ClipboardListIcon,
  condition: GitBranchIcon,
  decision_branch: GitForkIcon,
  knowledge_retrieval: BookOpenIcon,
  tool_execution: WrenchIcon,
  api_request: GlobeIcon,
  llm_response: SparklesIcon,
  human_handoff: UserRoundIcon,
  confirmation: CheckCheckIcon,
  error_handling: TriangleAlertIcon,
  retry: RotateCcwIcon,
  call_ending: PhoneOffIcon,
  post_call_action: FileTextIcon,
};

export type StepNodeType = Node<
  { step: WorkflowNode; problems: number },
  "step"
>;

/** One step of the call on the canvas: its type, name, what it says or does, and its problems. */
export function StepNode({
  data: { step, problems },
  selected,
}: NodeProps<StepNodeType>) {
  const Icon = STEP_ICONS[step.type];
  const detail = step.say ?? step.instructions ?? step.expects ?? step.purpose;
  return (
    <div
      className={cn(
        "flex h-[76px] w-[240px] flex-col justify-center rounded-lg border bg-card px-3 shadow-sm",
        problems > 0 && "border-destructive",
        selected && "ring-2 ring-ring",
      )}
    >
      {step.type !== "call_start" && (
        <Handle type="target" position={Position.Top} />
      )}
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0 text-primary" aria-hidden />
        <span className="truncate">{NODE_TYPE_LABELS[step.type]}</span>
        {problems > 0 && (
          <span className="ml-auto shrink-0 font-medium text-destructive">
            {problems} to fix
          </span>
        )}
      </div>
      <p className="truncate font-medium">{step.name}</p>
      {detail && (
        <p className="truncate text-xs text-muted-foreground">{detail}</p>
      )}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}
