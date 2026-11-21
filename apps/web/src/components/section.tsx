import { useId } from "react";

/** A titled section of a page or long form: a card with a header row, then its content. */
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
      className="rounded-xl border bg-card text-card-foreground shadow-xs"
    >
      <div className="grid gap-0.5 border-b px-5 py-4">
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        <p className="text-muted-foreground">{description}</p>
      </div>
      <div className="grid gap-5 p-5">{children}</div>
    </section>
  );
}
