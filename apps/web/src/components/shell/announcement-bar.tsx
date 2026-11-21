import Link from "next/link";

import { DismissAnnouncement } from "./dismiss-announcement";

export const ANNOUNCEMENT_KEY = "announcement-dismissed:new-look";

// Runs in <head> before first paint (root layout): a dismissed bar is hidden by CSS (globals.css)
// before it can flash, and --banner-height drops to 0 so the sidebar moves up.
export const ANNOUNCEMENT_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(ANNOUNCEMENT_KEY)}))document.documentElement.setAttribute("data-hide-announcement","")}catch(e){}`;

const link = "font-medium underline underline-offset-4 hover:no-underline";

/** One line across the very top of the app, closed for good with its X. */
export function AnnouncementBar() {
  return (
    <div
      data-slot="announcement-bar"
      role="region"
      aria-label="Announcement"
      className="relative flex h-(--banner-height) shrink-0 items-center justify-center gap-x-3 overflow-hidden border-b bg-card px-10 text-xs"
    >
      <p className="truncate">
        The dashboard has a new look. Everything you set up is where you left
        it.{" "}
        <Link href="/agents/new" className={link}>
          Hire an employee
        </Link>
        {" · "}
        <Link href="/analytics" className={link}>
          See performance
        </Link>
      </p>
      <DismissAnnouncement storageKey={ANNOUNCEMENT_KEY} />
    </div>
  );
}
