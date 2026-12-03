import {
  AudioLinesIcon,
  BookOpenIcon,
  BotIcon,
  ChartColumnIcon,
  CodeXmlIcon,
  CreditCardIcon,
  HashIcon,
  LayoutDashboardIcon,
  LightbulbIcon,
  ListChecksIcon,
  type LucideIcon,
  MegaphoneIcon,
  PhoneIncomingIcon,
  PlugIcon,
  PlusIcon,
  SettingsIcon,
  UsersIcon,
  ZapIcon,
} from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon };

// The sidebar's pages, also listed in the command palette. Leads, Campaigns, Instant leads,
// Inbound calls, Billing and Developers show sample data (src/lib/sample) until they have a backend.
export const HOME: NavItem = {
  href: "/dashboard",
  label: "Overview",
  icon: LayoutDashboardIcon,
};
export const EMPLOYEES: NavItem = {
  href: "/agents",
  label: "All agents",
  icon: BotIcon,
};
export const HIRE: NavItem = {
  href: "/agents/new",
  label: "New agent",
  icon: PlusIcon,
};

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "Insights",
    items: [
      { href: "/leads", label: "Leads", icon: UsersIcon },
      { href: "/calls", label: "Calls", icon: AudioLinesIcon },
      { href: "/analytics", label: "Analytics", icon: ChartColumnIcon },
      { href: "/improvements", label: "Improvements", icon: LightbulbIcon },
      { href: "/follow-ups", label: "Follow-ups", icon: ListChecksIcon },
    ],
  },
  {
    label: "Outreach",
    items: [
      { href: "/campaigns", label: "Campaigns", icon: MegaphoneIcon },
      { href: "/instant-leads", label: "Instant leads", icon: ZapIcon },
      {
        href: "/incoming-calls",
        label: "Inbound calls",
        icon: PhoneIncomingIcon,
      },
    ],
  },
  {
    label: "Workspace",
    items: [
      { href: "/numbers", label: "Phone numbers", icon: HashIcon },
      { href: "/billing", label: "Billing", icon: CreditCardIcon },
      { href: "/knowledge", label: "Knowledge", icon: BookOpenIcon },
      { href: "/integrations", label: "Integrations", icon: PlugIcon },
      { href: "/settings", label: "Settings", icon: SettingsIcon },
      { href: "/developers", label: "API & developers", icon: CodeXmlIcon },
    ],
  },
];

/** Every page in the sidebar, in order. */
export const ALL_PAGES: NavItem[] = [
  HOME,
  EMPLOYEES,
  HIRE,
  ...NAV_GROUPS.flatMap((g) => g.items),
];

/** The page a path belongs to: the longest matching href (/agents/new is "New agent"). */
export function currentSection(pathname?: string) {
  if (pathname === undefined) return undefined;
  return ALL_PAGES.map((p) => p.href)
    .filter((href) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.length - a.length)[0];
}
