import { cn } from "@/lib/utils";

/** A row of headline numbers: each a label, its value, and an optional note on what it's of. */
export function StatTiles({
  tiles,
  className,
}: {
  tiles: { label: string; value: string | number; note?: string }[];
  className?: string;
}) {
  return (
    <dl className={cn("grid grid-cols-2 gap-4 lg:grid-cols-4", className)}>
      {tiles.map(({ label, value, note }) => (
        <div
          key={label}
          className="flex flex-col gap-1 rounded-xl border bg-card p-4 shadow-xs"
        >
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-2xl font-semibold">{value}</dd>
          {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}
