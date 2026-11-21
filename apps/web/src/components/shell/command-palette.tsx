"use client";

import { MoonIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Suspense, use } from "react";

import { Avatar } from "@/components/ui/avatar";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";

import type { ShellData } from "./load-shell";
import { ALL_PAGES } from "./nav";

/** ⌘K: jump to any page or employee. */
export function CommandPalette({
  shell,
  open,
  onOpenChange,
}: {
  shell: Promise<ShellData | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const run = (action: () => void) => {
    onOpenChange(false);
    action();
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Search"
      description="Jump to a page or an employee."
    >
      <CommandInput placeholder="Search pages and employees…" />
      <CommandList>
        <CommandEmpty>Nothing matches that.</CommandEmpty>
        <CommandGroup heading="Pages">
          {ALL_PAGES.map(({ href, label, icon: Icon }) => (
            <CommandItem
              key={href}
              value={`${label} ${href}`}
              onSelect={() => run(() => router.push(href))}
            >
              <Icon aria-hidden />
              {label}
            </CommandItem>
          ))}
        </CommandGroup>
        <Suspense>
          <EmployeeCommands
            shell={shell}
            go={(href) => run(() => router.push(href))}
          />
        </Suspense>
        <CommandGroup heading="Preferences">
          <CommandItem
            value="Toggle dark mode theme"
            onSelect={() =>
              run(() => setTheme(resolvedTheme === "dark" ? "light" : "dark"))
            }
          >
            <MoonIcon aria-hidden />
            Toggle dark mode
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}

function EmployeeCommands({
  shell,
  go,
}: {
  shell: Promise<ShellData | null>;
  go: (href: string) => void;
}) {
  const data = use(shell);
  if (!data || data.agents.length === 0) return null;
  return (
    <CommandGroup heading="Employees">
      {data.agents.map(({ id, name }) => (
        <CommandItem
          key={id}
          value={`${name} ${id}`}
          onSelect={() => go(`/agents/${id}`)}
        >
          <Avatar name={name} className="size-5 text-[0.625rem]" />
          {name}
        </CommandItem>
      ))}
    </CommandGroup>
  );
}
