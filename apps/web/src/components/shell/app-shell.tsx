"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { AppSidebar } from "@/components/app-sidebar";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";

import { CommandPalette } from "./command-palette";
import { FloatingDock } from "./floating-dock";
import type { ShellData } from "./load-shell";
import { TopBar } from "./top-bar";

const WIDE = "(min-width: 1280px)"; // narrower than this, the sidebar starts collapsed to icons

function subscribeWide(onChange: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * The signed-in app's frame: gray page, sidebar, and the white main panel with its top bar.
 * `shell` is the layout's unawaited loadShell() promise; parts that need it suspend on their own.
 */
export function AppShell({
  shell,
  children,
}: {
  shell: Promise<ShellData | null>;
  children: React.ReactNode;
}) {
  // null until the window is measured (server render, hydration): CSS sizes the sidebar then (globals.css).
  const measured = useSyncExternalStore<boolean | null>(
    subscribeWide,
    () => window.matchMedia(WIDE).matches,
    () => null,
  );
  const wide = measured ?? true;
  // The user's own open/close holds until the window crosses 1280px; then the width decides again.
  const [choice, setChoice] = useState<{ wide: boolean; open: boolean }>();
  const open = choice?.wide === wide ? choice.open : wide;
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key?.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setSearching((was) => !was);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <SidebarProvider
      open={open}
      onOpenChange={(next) => setChoice({ wide, open: next })}
      data-sidebar-pending={measured === null || undefined}
      className="app-shell min-h-0 flex-1 bg-glow"
    >
      <AppSidebar shell={shell} onSearch={() => setSearching(true)} />
      <SidebarInset className="min-w-0 bg-card md:mb-2 md:mr-2 md:h-[calc(100svh-var(--banner-height)-1rem)] md:overflow-hidden md:rounded-xl md:border">
        <TopBar shell={shell} onSearch={() => setSearching(true)} />
        <div className="flex min-h-0 flex-1 flex-col md:overflow-y-auto">
          {children}
        </div>
      </SidebarInset>
      <CommandPalette
        shell={shell}
        open={searching}
        onOpenChange={setSearching}
      />
      <FloatingDock />
    </SidebarProvider>
  );
}
