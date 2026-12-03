/**
 * The mark's glyph on a 16px grid: a speech bubble with three voice bars cut out of it (evenodd),
 * so the tile shows through. app/icon.svg draws the same paths.
 */
const MARK_PATH =
  "M4 2h8a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H7.5l-3 2.6V12H4a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3z" +
  "M3.5 6.5a1 1 0 0 1 2 0v1a1 1 0 0 1-2 0zM7 5a1 1 0 0 1 2 0v4a1 1 0 0 1-2 0zM10.5 6.5a1 1 0 0 1 2 0v1a1 1 0 0 1-2 0z";

/** The product mark: an ink tile with the voice bubble glyph. */
function BrandMark() {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-primary text-primary-foreground">
      <svg viewBox="0 0 16 16" className="size-4" aria-hidden>
        <path d={MARK_PATH} fill="currentColor" fillRule="evenodd" />
      </svg>
    </span>
  );
}

/** The product mark and name. */
export function Brand() {
  return (
    <span className="flex items-center gap-2 font-heading text-lg leading-none">
      <BrandMark />
      Voice agents
    </span>
  );
}
