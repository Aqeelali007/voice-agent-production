"use client";

import { SearchIcon } from "lucide-react";

import { AppNav } from "@/components/app-nav";
import { Brand } from "@/components/brand";
import { CreditsCard } from "@/components/shell/credits-card";
import type { ShellData } from "@/components/shell/load-shell";
import { WorkspaceSwitcher } from "@/components/shell/workspace-switcher";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";

export function AppSidebar({
  shell,
  onSearch,
}: {
  shell: Promise<ShellData | null>;
  onSearch: () => void;
}) {
  return (
    <Sidebar
      variant="inset"
      collapsible="icon"
      // Below the announcement bar, which is 0 tall once dismissed.
      className="top-(--banner-height) h-[calc(100svh-var(--banner-height))]"
    >
      <SidebarHeader className="gap-2 pt-3">
        {/* Collapsed, as wide as the icon buttons, so the name is cut off just after the logo. */}
        <div className="flex h-8 items-center overflow-hidden px-1 whitespace-nowrap group-data-[collapsible=icon]:w-8">
          <Brand />
        </div>
        <WorkspaceSwitcher shell={shell} />
        {/* On wider screens search lives in the top bar; this one serves the mobile sheet. */}
        <SidebarMenu className="md:hidden">
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Search (⌘K)"
              onClick={onSearch}
              aria-keyshortcuts="Meta+K Control+K"
              className="border bg-card text-muted-foreground shadow-xs hover:border-primary/20 hover:bg-card hover:text-foreground"
            >
              <SearchIcon aria-hidden />
              <span>Search</span>
              <kbd className="ml-auto rounded border bg-muted/60 px-1 font-sans text-[0.6875rem] text-muted-foreground">
                ⌘K
              </kbd>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Main">
          <AppNav shell={shell} />
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <CreditsCard shell={shell} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
