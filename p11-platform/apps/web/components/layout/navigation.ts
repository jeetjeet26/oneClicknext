import {
  BarChart3,
  BookOpen,
  Bot,
  Building2,
  FileText,
  Globe,
  Home,
  LayoutDashboard,
  MessageSquare,
  Plug,
  Settings,
  Sparkles,
  Star,
  TrendingUp,
  User,
  Users,
  Wand2,
  type LucideIcon,
} from "lucide-react";

export type NavigationScope = "portfolio" | "community" | "admin";
export type NavigationTab = { href: string; label: string };
export type NavigationItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  description: string;
  /** Sibling pages that share this destination, shown as tabs above the page. */
  tabs?: NavigationTab[];
  /** Other path prefixes that belong to this destination. */
  includes?: string[];
};
export type NavigationGroup = {
  scope: NavigationScope;
  label: string;
  items: NavigationItem[];
};

// Portfolio pages cover every community. Community pages follow the community
// chosen in the sidebar. Admin pages manage the agency itself.
export const navigationGroups: NavigationGroup[] = [
  {
    scope: "portfolio",
    label: "Portfolio",
    items: [
      {
        href: "/dashboard/home",
        label: "Home",
        icon: Home,
        description: "Every community at a glance",
        includes: ["/dashboard/properties"],
      },
      {
        href: "/dashboard/portfolio",
        label: "Assistant",
        icon: Bot,
        description: "Ask about or compare several communities",
      },
    ],
  },
  {
    scope: "community",
    label: "Community",
    items: [
      {
        href: "/dashboard",
        label: "Overview",
        icon: LayoutDashboard,
        description: "This community's last 30 days",
      },
      {
        href: "/dashboard/community",
        label: "Community knowledge",
        icon: BookOpen,
        description: "Facts, floor plans, sources, files and brand",
        includes: ["/dashboard/brandforge"],
      },
      {
        href: "/dashboard/leads",
        label: "Leads",
        icon: Users,
        description: "Leads, tours and follow-up",
        tabs: [
          { href: "/dashboard/leads", label: "Leads and tours" },
          { href: "/dashboard/leadpulse", label: "Lead scoring" },
        ],
      },
      {
        href: "/dashboard/lumaleasing",
        label: "Conversations",
        icon: MessageSquare,
        description: "Leasing assistant chats and inquiries",
      },
      {
        href: "/dashboard/reviewflow",
        label: "Reviews",
        icon: Star,
        description: "Resident and visitor reviews, replies and reputation",
      },
      {
        href: "/dashboard/intelligence",
        label: "Performance",
        icon: BarChart3,
        description: "Campaign results, data sources and recommendations",
      },
      {
        href: "/dashboard/siteforge",
        label: "Website",
        icon: Globe,
        description: "Website generation and versions",
      },
      {
        href: "/dashboard/forgestudio",
        label: "Content",
        icon: Wand2,
        description: "Social content and creative",
      },
      {
        href: "/dashboard/marketvision",
        label: "Market, Search & AI",
        icon: TrendingUp,
        description: "Competitors, pricing, search visibility and AI answers",
        tabs: [
          { href: "/dashboard/marketvision", label: "Competitors and pricing" },
          { href: "/dashboard/propertyaudit", label: "Search & AI" },
        ],
      },
      {
        href: "/dashboard/delivery",
        label: "Reporting",
        icon: FileText,
        description: "Client reports, agency review and history",
        tabs: [
          { href: "/dashboard/delivery", label: "Client reports" },
          { href: "/dashboard/agency", label: "Agency review" },
          { href: "/dashboard/activity", label: "Activity history" },
        ],
      },
      {
        href: "/dashboard/pipelines",
        label: "Setup",
        icon: Plug,
        description: "Data imports, CRM and workflows",
        tabs: [
          { href: "/dashboard/pipelines", label: "Data imports" },
          { href: "/dashboard/settings/crm", label: "CRM" },
          { href: "/dashboard/settings/workflows", label: "Workflows" },
        ],
      },
    ],
  },
  {
    scope: "admin",
    label: "Admin",
    items: [
      {
        href: "/dashboard/team",
        label: "Team and clients",
        icon: Building2,
        description: "Team access and client logins",
        tabs: [
          { href: "/dashboard/team", label: "Team" },
          { href: "/dashboard/clients", label: "Client access" },
        ],
      },
      {
        href: "/dashboard/settings",
        label: "Settings",
        icon: Settings,
        description: "Organization, account and ad accounts",
        tabs: [
          { href: "/dashboard/settings", label: "Organization and account" },
          { href: "/dashboard/settings/advertising", label: "Advertising accounts" },
        ],
      },
    ],
  },
];

export const portalNavigation = [
  { href: "/client", label: "Home", icon: LayoutDashboard },
  { href: "/client/performance", label: "Results", icon: BarChart3 },
  { href: "/client/properties", label: "Properties", icon: Building2 },
  { href: "/client/reports", label: "Reports", icon: FileText },
  {
    href: "/client/conversations",
    label: "Conversations",
    icon: MessageSquare,
  },
];

export type CurrentSection = {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
  scope: NavigationScope;
  tabs?: NavigationTab[];
  /** The tab that owns the current path, when the destination has tabs. */
  activeTab?: string;
};

function owns(href: string, path: string) {
  return path === href || (href !== "/dashboard" && path.startsWith(href + "/"));
}

export function currentSection(path: string): CurrentSection {
  if (path === "/dashboard/profile") return { href: path, label: "Profile", description: "Account settings", icon: User, scope: "admin" };
  let best: { section: CurrentSection; length: number } | null = null;
  for (const group of navigationGroups) {
    for (const item of group.items) {
      // The longest matching path wins, so /dashboard/settings/crm belongs to Setup, not Settings.
      const candidates = [item.href, ...(item.tabs?.map((tab) => tab.href) ?? []), ...(item.includes ?? [])];
      for (const href of candidates) {
        if (!owns(href, path) || (best && best.length >= href.length)) continue;
        const activeTab = item.tabs?.filter((tab) => owns(tab.href, path)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
        best = {
          length: href.length,
          section: { href: item.href, label: item.label, description: item.description, icon: item.icon, scope: group.scope, tabs: item.tabs, activeTab },
        };
      }
    }
  }
  return (
    best?.section ?? {
      label: "Workspace",
      description: "Your property workspace",
      icon: Sparkles,
      href: "/dashboard",
      scope: "community",
    }
  );
}
