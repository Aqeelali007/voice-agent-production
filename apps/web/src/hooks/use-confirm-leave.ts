import { useEffect } from "react";

/**
 * While there are unsaved changes, a click on a link in the app asks first. `beforeunload` covers
 * reloads and closing the tab, but not Next's in-app navigation. Capture phase on the document runs
 * before the link's own handler, so cancelling stops both.
 */
export function useConfirmLeave(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a[href]");
      // a new tab or window leaves this page (and its edits) where it is
      if (
        !link ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        link.getAttribute("target") === "_blank"
      )
        return;
      if (window.confirm("You have unsaved changes. Leave without saving?"))
        return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [dirty]);
}
