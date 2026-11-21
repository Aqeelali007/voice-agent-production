import {
  BookOpenIcon,
  ChartColumnIcon,
  CodeIcon,
  HashIcon,
  HouseIcon,
  LightbulbIcon,
  ListChecksIcon,
  type LucideIcon,
  MegaphoneIcon,
  MessagesSquareIcon,
  PhoneIncomingIcon,
  PlugIcon,
  PlusIcon,
  SettingsIcon,
  UsersIcon,
  UsersRoundIcon,
  WalletIcon,
  ZapIcon,
} from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon };

// The sidebar's pages, also listed in the command palette. Leads, Campaigns, Instant leads,
// Incoming calls, Numbers, Billing and Developers show sample data (src/lib/sample) until they have a backend.
export const HOME: NavItem = {
  href: "/dashboard",
  label: "Home",
  icon: HouseIcon,
};
export const EMPLOYEES: NavItem = {
  href: "/agents",
  label: "All employees",
  icon: UsersRoundIcon,
};
export const HIRE: NavItem = {
  href: "/agents/new",
  label: "Hire an employee",
  icon: PlusIcon,
};

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "Results",
    items: [
      { href: "/leads", label: "Leads", icon: UsersIcon },
      { href: "/calls", label: "Conversations", icon: MessagesSquareIcon },
      { href: "/analytics", label: "Performance", icon: ChartColumnIcon },
      { href: "/improvements", label: "Improvements", icon: LightbulbIcon },
      { href: "/follow-ups", label: "Follow-ups", icon: ListChecksIcon },
    ],
  },
  {
    label: "Calling",
    items: [
      { href: "/campaigns", label: "Campaigns", icon: MegaphoneIcon },
      { href: "/instant-leads", label: "Instant leads", icon: ZapIcon },
      {
        href: "/incoming-calls",
        label: "Incoming calls",
        icon: PhoneIncomingIcon,
      },
    ],
  },
  {
    label: "Workspace",
    items: [
      { href: "/numbers", label: "Numbers & channels", icon: HashIcon },
      { href: "/billing", label: "Credits & billing", icon: WalletIcon },
      { href: "/knowledge", label: "Knowledge", icon: BookOpenIcon },
      { href: "/integrations", label: "Integrations", icon: PlugIcon },
      { href: "/settings", label: "Settings", icon: SettingsIcon },
      { href: "/developers", label: "Developers", icon: CodeIcon },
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

/** The page a path belongs to: the longest matching href (/agents/new is "Hire an employee"). */
export function currentSection(pathname?: string) {
  if (pathname === undefined) return undefined;
  return ALL_PAGES.map((p) => p.href)
    .filter((href) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.length - a.length)[0];
}
