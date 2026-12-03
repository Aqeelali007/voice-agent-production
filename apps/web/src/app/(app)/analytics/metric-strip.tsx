import { useId } from "react";

import { cn } from "@/lib/utils";

export type Metric = { label: string; value: string | number; note?: string };

/**
 * Headline numbers in one panel, Stripe-style: a header, then a grid of figures split by hairlines.
 * The first figure leads (larger) when `lead` is set; every figure keeps its label and what it's of.
 */
export function MetricStrip({
  title,
  description,
  metrics,
  lead = false,
  footer,
  className,
}: {
  title: string;
  description?: string;
  metrics: Metric[];
  lead?: boolean;
  footer?: React.ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-elevated"
    >
      <div className="grid gap-0.5 border-b px-4 py-3 sm:px-5">
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        {description && (
          <p className="text-xs text-muted-foreground">{description}</p>
        )}
      </div>
      {/* each figure draws its top and left hairline; shifted by 1px, the panel clips the outer ones at any column count */}
      <dl
        className={cn(
          "-mt-px -ml-px grid min-w-0 grid-cols-2 sm:grid-cols-3",
          className,
        )}
      >
        {metrics.map(({ label, value, note }, index) => (
          <div
            key={label}
            className={cn(
              "flex min-w-0 flex-col gap-1 border-t border-l px-4 py-4 sm:px-5",
              lead && index === 0 && "col-span-2 sm:col-span-1",
            )}
          >
            <dt className="text-xs font-medium text-muted-foreground">
              {label}
            </dt>
            <dd
              className={cn(
                "truncate font-semibold tracking-tight tabular-nums",
                lead && index === 0 ? "text-3xl" : "text-2xl",
              )}
            >
              {value}
            </dd>
            {note && (
              <dd className="text-xs leading-4 text-muted-foreground">
                {note}
              </dd>
            )}
          </div>
        ))}
      </dl>
      {footer && (
        <div className="border-t bg-muted/20 px-4 py-3 text-xs leading-5 text-muted-foreground sm:px-5">
          {footer}
        </div>
      )}
    </section>
  );
}
