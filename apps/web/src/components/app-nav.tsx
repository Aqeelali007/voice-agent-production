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

// 36px rows at 13px with 1.75-stroke icons. The active item gets a tinted fill and a short champagne bar on its leading edge.
const ITEM =
  "relative h-9 border border-transparent text-[0.8125rem] before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full [&>svg]:stroke-[1.75] [&>svg]:text-muted-foreground data-active:border-primary/15 data-active:bg-primary/8 data-active:font-medium data-active:text-foreground data-active:before:bg-highlight data-active:hover:bg-primary/10 data-active:[&>svg]:text-highlight-foreground";
const LABEL =
  "text-[0.6875rem] font-medium tracking-[0.08em] text-muted-foreground/80 uppercase";
// More room above each labelled group, except when collapsed to icons.
const GROUP = "pt-3 group-data-[collapsible=icon]:pt-2";
// The one call to action: the solid ink fill, with no hover tint over it.
const CTA =
  "h-9 justify-start bg-primary text-[0.8125rem] font-medium text-primary-foreground shadow-xs hover:bg-primary/90 hover:text-primary-foreground active:text-primary-foreground data-active:text-primary-foreground data-active:ring-2 data-active:ring-primary/30 [&>svg]:stroke-[2.25]";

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
        <SidebarMenu>
          {item(HOME)}
          <SidebarMenuItem className="mt-1">
            <SidebarMenuButton
              isActive={current === HIRE.href}
              tooltip={HIRE.label}
              className={CTA}
              render={
                <Link
                  href={HIRE.href}
                  aria-current={current === HIRE.href ? "page" : undefined}
                  onClick={close}
                />
              }
            >
              <HIRE.icon aria-hidden />
              <span>{HIRE.label}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      <SidebarGroup className={GROUP}>
        <SidebarGroupLabel className={LABEL}>Agents</SidebarGroupLabel>
        <SidebarMenu>
          <Employees
            shell={shell}
            pathname={pathname}
            active={current === EMPLOYEES.href}
            onNavigate={close}
          />
        </SidebarMenu>
      </SidebarGroup>
      {NAV_GROUPS.map((group) => (
        <SidebarGroup key={group.label} className={GROUP}>
          <SidebarGroupLabel className={LABEL}>{group.label}</SidebarGroupLabel>
          <SidebarMenu>{group.items.map(item)}</SidebarMenu>
        </SidebarGroup>
      ))}
    </>
  );
}

/** "All agents" with the count and a collapsible list of the workspace's agents. */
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
        aria-label={open ? "Hide agents" : "Show agents"}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
        className="peer-data-[size=default]/menu-button:top-2"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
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
    <SidebarMenuBadge className="right-7 peer-data-[size=default]/menu-button:top-2 text-muted-foreground">
      {data.agents.length}
    </SidebarMenuBadge>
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
