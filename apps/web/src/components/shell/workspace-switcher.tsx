"use client";

import { ChevronsUpDownIcon, LogOutIcon, SettingsIcon } from "lucide-react";
import Link from "next/link";
import { Suspense, use, useTransition } from "react";

import { signOut } from "@/app/(app)/settings/actions";
import { Avatar } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";

import type { ShellData } from "./load-shell";

/** The workspace card: its name and who is signed in, with settings and sign-out in its menu. */
export function WorkspaceSwitcher({
  shell,
}: {
  shell: Promise<ShellData | null>;
}) {
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Suspense fallback={<Skeleton className="h-12 w-full rounded-lg" />}>
          <Switcher shell={shell} />
        </Suspense>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function Switcher({ shell }: { shell: Promise<ShellData | null> }) {
  const data = use(shell);
  const [signingOut, startSigningOut] = useTransition();
  if (!data) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <SidebarMenuButton
            size="lg"
            className="border bg-card shadow-xs hover:bg-card aria-expanded:bg-card"
          />
        }
      >
        <Avatar
          name={data.workspace}
          letters={2}
          className="size-8 rounded-lg bg-primary text-xs text-primary-foreground"
        />
        <span className="grid min-w-0 flex-1 text-left leading-tight">
          <span className="truncate font-medium">{data.workspace}</span>
          <span className="truncate text-xs text-muted-foreground">
            {data.email}
          </span>
        </span>
        <ChevronsUpDownIcon aria-hidden className="ml-auto text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-(--anchor-width) min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            Signed in as{" "}
            <span className="font-medium text-foreground">{data.name}</span>
            <span className="block truncate">{data.email}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLinkItem render={<Link href="/settings" />}>
          <SettingsIcon aria-hidden />
          Settings
        </DropdownMenuLinkItem>
        <DropdownMenuItem
          disabled={signingOut}
          onClick={() => startSigningOut(() => signOut())}
        >
          <LogOutIcon aria-hidden />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
