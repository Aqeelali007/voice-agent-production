/** A checkbox with its label and an optional description, wired up for screen readers. */
export function Choice({
  id,
  label,
  description,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="flex items-center gap-2 font-medium">
        <input
          id={id}
          type="checkbox"
          className="accent-primary"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={description ? `${id}-description` : undefined}
        />
        {label}
      </label>
      {description && (
        <p id={`${id}-description`} className="pl-6 text-muted-foreground">
          {description}
        </p>
      )}
    </div>
  );
}
