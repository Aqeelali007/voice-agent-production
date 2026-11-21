import type { LucideIcon } from "lucide-react";

/**
 * The head of every page: an optional icon tile, the page's one h1, an optional one-line subtitle,
 * and page-level actions (children) on the same row, right-aligned.
 */
export function PageHeader({
  title,
  description,
  icon: Icon,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  icon?: LucideIcon;
  children?: React.ReactNode;
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-5 md:px-6 md:pt-6">
      {Icon && (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-card shadow-xs">
          <Icon className="size-4" aria-hidden />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <h1
          title={title}
          className="truncate text-lg leading-snug font-semibold"
        >
          {title}
        </h1>
        {description && (
          <p className="truncate text-muted-foreground">{description}</p>
        )}
      </div>
      {children && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {children}
        </div>
      )}
    </header>
  );
}

export function PageBody({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col gap-4 p-4 md:p-6">{children}</div>
  );
}
