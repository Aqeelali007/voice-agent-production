"use client"

import { Radio as RadioPrimitive } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"
import { cn } from "cn"

/**
 * A pill of mutually exclusive options ("7 days | 30 days | 90 days"); the picked one is black.
 * A radio group underneath, so arrow keys move and screen readers announce the choice.
 * Label it with aria-label.
 */
function SegmentedControl<Value extends string>({
  options,
  value,
  onValueChange,
  className,
  ...props
}: Omit<RadioGroupPrimitive.Props, "value" | "onValueChange"> & {
  options: readonly { value: Value; label: React.ReactNode }[]
  value: Value
  onValueChange: (value: Value) => void
}) {
  return (
    <RadioGroupPrimitive
      data-slot="segmented-control"
      value={value}
      onValueChange={(v) => onValueChange(v as Value)}
      className={cn(
        "inline-flex h-8 w-fit items-center gap-0.5 rounded-full border bg-muted p-0.5",
        className
      )}
      {...props}
    >
      {options.map((option) => (
        <RadioPrimitive.Root
          key={option.value}
          value={option.value}
          className="inline-flex h-full items-center rounded-full px-3 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:bg-primary data-checked:text-primary-foreground data-disabled:opacity-50"
        >
          {option.label}
        </RadioPrimitive.Root>
      ))}
    </RadioGroupPrimitive>
  )
}

export { SegmentedControl }
