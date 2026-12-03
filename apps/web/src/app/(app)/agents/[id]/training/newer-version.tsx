import { Button } from "@/components/ui/button";

/** Shown when a save finds something newer: the saved version (the children), and which one to go on from. */
export function NewerVersion({
  what,
  onKeep,
  onUse,
  children,
}: {
  what: string;
  onKeep: () => void;
  onUse: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-3 rounded-xl border border-warning/30 bg-warning-soft p-4">
      <p role="alert">
        {what} changed somewhere else while you were editing here. Choose which
        version to keep.
      </p>
      <details className="min-w-0">
        <summary className="w-fit cursor-pointer font-medium">
          See the saved version
        </summary>
        <div className="max-h-60 overflow-y-auto pt-2 wrap-break-word whitespace-pre-wrap">
          {children}
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onKeep}>
          Keep my version
        </Button>
        <Button variant="outline" size="sm" onClick={onUse}>
          Use the saved version
        </Button>
      </div>
    </div>
  );
}
