import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * One block of configuration, Vercel-style: title and description, the setting itself, then a footer strip
 * for the action and a one-line hint. `danger` marks an irreversible action. Used by Settings and Integrations.
 */
export function SettingsCard({
  title,
  description,
  badge,
  action,
  footer,
  danger = false,
  children,
}: {
  title: string;
  description: React.ReactNode;
  badge?: React.ReactNode; // beside the title, e.g. a status
  action?: React.ReactNode; // the header's right side
  footer?: React.ReactNode;
  danger?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <Card
      className={cn(
        "min-w-0 overflow-hidden",
        danger && "border-destructive/30",
      )}
    >
      {/* without a body, the footer's own hairline separates it */}
      <CardHeader className={cn(!children && "border-b-0")}>
        <div className="grid min-w-0 gap-0.5">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {title}
            {badge}
          </CardTitle>
          <CardDescription className="text-pretty">
            {description}
          </CardDescription>
        </div>
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      {children && (
        <CardContent className="grid min-w-0 gap-4">{children}</CardContent>
      )}
      {footer && (
        <CardFooter
          className={cn(
            "flex-wrap gap-3 text-muted-foreground",
            danger ? "bg-destructive-soft" : "bg-muted/20",
          )}
        >
          {footer}
        </CardFooter>
      )}
    </Card>
  );
}
