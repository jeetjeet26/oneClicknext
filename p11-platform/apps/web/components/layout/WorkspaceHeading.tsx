"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { currentSection } from "./navigation";
import { usePropertyContext } from "./PropertyContext";

/** Says which level the page belongs to: the portfolio, one community, or agency admin. */
export function WorkspaceHeading() {
  const section = currentSection(usePathname());
  const { currentProperty } = usePropertyContext();
  const scope = section.scope === "portfolio" ? "Portfolio" : section.scope === "admin" ? "Admin" : currentProperty.name;
  return (
    <div className="console-location">
      <span className="truncate">{scope}</span>
      <span aria-hidden="true">/</span>
      <strong>{section.label}</strong>
    </div>
  );
}

/** Sibling pages of one destination, for example Leads and tours beside Lead scoring. */
export function SectionTabs() {
  const section = currentSection(usePathname());
  if (!section.tabs) return null;
  return (
    <nav aria-label={`${section.label} pages`} className="workspace-tabs console-section-tabs">
      {section.tabs.map((tab) => (
        <Link key={tab.href} href={tab.href} aria-current={section.activeTab === tab.href ? "page" : undefined}>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
