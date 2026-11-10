"use client";

import { AudioLinesIcon, BotIcon, PhoneIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";

const SECTIONS = [
  { href: "/agents", label: "Agents", icon: BotIcon },
  { href: "/voices", label: "Voices", icon: AudioLinesIcon },
  { href: "/calls", label: "Calls", icon: PhoneIcon },
] as const;

/** The sidebar's sections, with the current one highlighted. */
export function AppNav() {
  return <NavLinks pathname={usePathname()} />;
}

/** Without a pathname nothing is highlighted: the fallback while the pathname is unknown. */
export function NavLinks({ pathname }: { pathname?: string }) {
  const { setOpenMobile } = useSidebar();

  return (
    <SidebarMenu>
      {SECTIONS.map(({ href, label, icon: Icon }) => {
        const current =
          pathname !== undefined &&
          (pathname === href || pathname.startsWith(`${href}/`));
        return (
          <SidebarMenuItem key={href}>
            <SidebarMenuButton
              isActive={current}
              render={
                <Link
                  href={href}
                  aria-current={current ? "page" : undefined}
                  onClick={() => setOpenMobile(false)}
                />
              }
            >
              <Icon aria-hidden />
              <span>{label}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}
