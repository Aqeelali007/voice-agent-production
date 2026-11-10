import { useId } from "react";

/** A titled section of a page or long form; sections are separated by a rule. */
export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="grid gap-5 border-t pt-8 first:border-t-0 first:pt-0"
    >
      <div className="grid gap-1">
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        <p className="text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}
