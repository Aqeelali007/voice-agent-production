import * as React from "react"
import { cn } from "cn"

/** The first letters of a name's first words: initials("Smile Care", 2) is "SC". */
function initials(name: string, letters = 1) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, letters)
      .map((word) => word[0]!.toUpperCase())
      .join("") || "?"
  )
}

/** A square (default) or round tile with a name's initials. Decorative: show the name beside it. */
function Avatar({
  name,
  letters,
  shape = "square",
  className,
  ...props
}: React.ComponentProps<"span"> & {
  name: string
  letters?: number
  shape?: "square" | "round"
}) {
  return (
    <span
      data-slot="avatar"
      aria-hidden
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center bg-muted text-[0.6875rem] font-semibold text-foreground select-none",
        shape === "round" ? "rounded-full" : "rounded-md",
        className
      )}
      {...props}
    >
      {initials(name, letters)}
    </span>
  )
}

export { Avatar, initials }
