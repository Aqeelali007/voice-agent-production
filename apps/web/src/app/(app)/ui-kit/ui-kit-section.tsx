export function UiKitSection({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  const id = title.replaceAll(" ", "-").toLowerCase();
  return (
    <section className="grid gap-3" aria-labelledby={id}>
      <div>
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        <p className="max-w-2xl text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}
