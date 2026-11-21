import { AnnouncementBar } from "@/components/shell/announcement-bar";
import { AppShell } from "@/components/shell/app-shell";
import { loadShell } from "@/components/shell/load-shell";

// The signed-in app. proxy.ts keeps signed-out visitors out; each page still checks the session
// with requireOrg(), because layouts don't re-run on every navigation.
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col bg-sidebar">
      <AnnouncementBar />
      {/* Not awaited: the shell's names and counts stream in without holding up the page. */}
      <AppShell shell={loadShell()}>{children}</AppShell>
    </div>
  );
}
