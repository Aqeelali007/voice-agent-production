import { AudioWaveformIcon } from "lucide-react";
import { Suspense } from "react";

import { AppNav, NavLinks } from "@/components/app-nav";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarHeader,
  SidebarRail,
} from "@/components/ui/sidebar";

export function AppSidebar() {
  return (
    <Sidebar>
      <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col">
        <SidebarHeader>
          <div className="flex h-8 items-center gap-2 px-2 font-semibold">
            <AudioWaveformIcon className="size-4 text-primary" aria-hidden />
            Voice agents
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            {/* usePathname suspends on pages with unknown params (/agents/[id]); until then, no highlight. */}
            <Suspense fallback={<NavLinks />}>
              <AppNav />
            </Suspense>
          </SidebarGroup>
        </SidebarContent>
      </nav>
      <SidebarRail />
    </Sidebar>
  );
}
