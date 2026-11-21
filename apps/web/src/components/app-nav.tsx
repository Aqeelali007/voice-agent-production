"use client";

import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, use, useId, useState } from "react";

import type { ShellData } from "@/components/shell/load-shell";
import {
  currentSection,
  EMPLOYEES,
  HIRE,
  HOME,
  NAV_GROUPS,
  type NavItem,
} from "@/components/shell/nav";
import { Avatar } from "@/components/ui/avatar";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

type Shell = Promise<ShellData | null>;

// The active page is a white pill with a hairline border; other icons are gray.
const ITEM =
  "border border-transparent [&>svg]:text-muted-foreground data-active:border-border data-active:bg-card data-active:shadow-xs data-active:hover:bg-card data-active:[&>svg]:text-foreground";
const LABEL = "text-[0.6875rem] font-medium tracking-wide uppercase";

/** The sidebar's sections, with the current one highlighted. */
export function AppNav({ shell }: { shell: Shell }) {
  // usePathname suspends on pages with unknown params; until then, no highlight.
  return (
    <Suspense fallback={<NavLinks shell={shell} />}>
      <CurrentNav shell={shell} />
    </Suspense>
  );
}

function CurrentNav({ shell }: { shell: Shell }) {
  return <NavLinks shell={shell} pathname={usePathname()} />;
}

/** Without a pathname nothing is highlighted: the fallback while the pathname is unknown. */
export function NavLinks({
  shell,
  pathname,
}: {
  shell: Shell;
  pathname?: string;
}) {
  const { setOpenMobile } = useSidebar();
  const current = currentSection(pathname);
  const close = () => setOpenMobile(false);

  const item = ({ href, label, icon: Icon }: NavItem) => (
    <SidebarMenuItem key={href}>
      <SidebarMenuButton
        isActive={href === current}
        tooltip={label}
        className={ITEM}
        render={
          <Link
            href={href}
            aria-current={href === current ? "page" : undefined}
            onClick={close}
          />
        }
      >
        <Icon aria-hidden />
        <span>{label}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );

  return (
    <>
      <SidebarGroup>
        <SidebarMenu>{item(HOME)}</SidebarMenu>
      </SidebarGroup>
      <SidebarGroup>
        <SidebarGroupLabel className={LABEL}>AI employees</SidebarGroupLabel>
        <SidebarMenu>
          <Employees
            shell={shell}
            pathname={pathname}
            active={current === EMPLOYEES.href}
            onNavigate={close}
          />
          {item(HIRE)}
        </SidebarMenu>
      </SidebarGroup>
      {NAV_GROUPS.map((group) => (
        <SidebarGroup key={group.label}>
          <SidebarGroupLabel className={LABEL}>{group.label}</SidebarGroupLabel>
          <SidebarMenu>{group.items.map(item)}</SidebarMenu>
        </SidebarGroup>
      ))}
    </>
  );
}

/** "All employees" with the count and a collapsible list of the workspace's agents. */
function Employees({
  shell,
  pathname,
  active,
  onNavigate,
}: {
  shell: Shell;
  pathname?: string;
  active: boolean;
  onNavigate: () => void;
}) {
  const [open, setOpen] = useState(true);
  const listId = useId();
  const Icon = EMPLOYEES.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        tooltip={EMPLOYEES.label}
        className={ITEM}
        render={
          <Link
            href={EMPLOYEES.href}
            aria-current={pathname === EMPLOYEES.href ? "page" : undefined}
            onClick={onNavigate}
          />
        }
      >
        <Icon aria-hidden />
        <span>{EMPLOYEES.label}</span>
      </SidebarMenuButton>
      <Suspense>
        <EmployeeCount shell={shell} />
      </Suspense>
      <SidebarMenuAction
        aria-label={open ? "Hide employees" : "Show employees"}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("transition-transform", open && "rotate-90")}
        />
      </SidebarMenuAction>
      <Suspense>
        <EmployeeList
          id={listId}
          hidden={!open}
          shell={shell}
          pathname={pathname}
          onNavigate={onNavigate}
        />
      </Suspense>
    </SidebarMenuItem>
  );
}

function EmployeeCount({ shell }: { shell: Shell }) {
  const data = use(shell);
  if (!data) return null;
  return (
    <SidebarMenuBadge className="right-7">{data.agents.length}</SidebarMenuBadge>
  );
}

function EmployeeList({
  id,
  hidden,
  shell,
  pathname,
  onNavigate,
}: {
  id: string;
  hidden: boolean;
  shell: Shell;
  pathname?: string;
  onNavigate: () => void;
}) {
  const data = use(shell);
  if (!data || data.agents.length === 0) return null;
  return (
    <SidebarMenuSub id={id} hidden={hidden}>
      {data.agents.map(({ id: agentId, name }) => {
        const href = `/agents/${agentId}`;
        const here =
          pathname !== undefined &&
          (pathname === href || pathname.startsWith(`${href}/`));
        return (
          <SidebarMenuSubItem key={agentId}>
            <SidebarMenuSubButton
              isActive={here}
              render={
                <Link
                  href={href}
                  aria-current={pathname === href ? "page" : undefined}
                  onClick={onNavigate}
                />
              }
            >
              <Avatar name={name} className="size-5 text-[0.625rem]" />
              <span>{name}</span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        );
      })}
    </SidebarMenuSub>
  );
}
