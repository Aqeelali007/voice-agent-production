import type { DocumentStatus } from "@/db/schema";
import { cn } from "@/lib/utils";

const STATUS: Record<DocumentStatus, { label: string; tone: string }> = {
  queued: { label: "Waiting", tone: "bg-muted-foreground/60" },
  processing: {
    label: "Reading",
    tone: "bg-primary motion-safe:animate-pulse",
  },
  ready: { label: "Ready", tone: "bg-primary" },
  failed: { label: "Failed", tone: "bg-destructive" },
};

export function DocumentStatusBadge({ status }: { status: DocumentStatus }) {
  const { label, tone } = STATUS[status];
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium">
      <span aria-hidden className={cn("size-1.5 rounded-full", tone)} />
      {label}
    </span>
  );
}

export function formatBytes(bytes: number) {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
