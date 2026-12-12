'use client'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { currentSection } from './navigation'
import { usePropertyContext } from './PropertyContext'

/** Says which level the page belongs to: the portfolio, one community, or agency admin. */
export function WorkspaceHeading() {
  const section = currentSection(usePathname())
  const fromPortfolio = useSearchParams().get('fromPortfolio') === '1'
  const { currentProperty } = usePropertyContext()
  const scope =
    section.scope === 'portfolio' ? 'Portfolio' : section.scope === 'admin' ? 'Admin' : currentProperty.name
  return (
    <div className="console-location">
      {fromPortfolio && (
        <Link href="/dashboard/home" aria-label="Back to portfolio" className="pf-return">
          ← <span>Portfolio</span>
        </Link>
      )}
      <span className="truncate" title={scope}>
        {scope}
      </span>
      <span aria-hidden="true">/</span>
      <strong>{section.label}</strong>
    </div>
  )
}

/** Sibling pages of one destination, for example Leads and tours beside Lead scoring. */
export function SectionTabs() {
  const section = currentSection(usePathname())
  if (!section.tabs) return null
  return (
    <nav aria-label={`${section.label} pages`} className="workspace-tabs console-section-tabs">
      {section.tabs.map((tab) => (
        <Link key={tab.href} href={tab.href} aria-current={section.activeTab === tab.href ? 'page' : undefined}>
          {tab.label}
        </Link>
      ))}
    </nav>
  )
}
