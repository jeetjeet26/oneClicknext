import { load } from 'cheerio'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { currentSection, navigationGroups } from './navigation'
import { Sidebar } from './Sidebar'
import { WorkspaceHeading } from './WorkspaceHeading'

const location = vi.hoisted(() => ({ url: new URL('https://hellop11.com/dashboard') }))

vi.mock('./PropertyContext', () => ({
  usePropertyContext: () => ({
    properties: [{ id: 'a', name: 'Cayman' }], currentProperty: { id: 'a', name: 'Cayman' },
    setProperty: () => {}, loading: false, loadError: null, isSwitchingProperty: false,
  }),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => location.url.pathname,
  useSearchParams: () => location.url.searchParams,
}))

describe('console navigation', () => {
  it.each([
    ['/dashboard/intelligence?section=campaigns', '/dashboard/intelligence', 'Performance', 'Cayman'],
    ['/dashboard', '/dashboard', 'Overview', 'Cayman'],
    ['/dashboard/leadpulse', '/dashboard/leads', 'Leads', 'Cayman'],
    ['/dashboard/settings/crm', '/dashboard/pipelines', 'Setup', 'Cayman'],
    ['/dashboard/settings/advertising', '/dashboard/settings', 'Settings', 'Admin'],
    ['/dashboard/marketvision', '/dashboard/marketvision', 'Market, Search & AI', 'Cayman'],
    ['/dashboard/propertyaudit', '/dashboard/marketvision', 'Market, Search & AI', 'Cayman'],
    ['/dashboard/reviewflow', '/dashboard/reviewflow', 'Reviews', 'Cayman'],
    ['/dashboard/properties/new', '/dashboard/home', 'Home', 'Portfolio'],
  ])('shows the active workspace for %s', (path, activeHref, heading, scope) => {
    location.url = new URL(path, 'https://hellop11.com')
    const markup = renderToStaticMarkup(
      createElement(Fragment, null, createElement(Sidebar), createElement(WorkspaceHeading)),
    )
    const $ = load(markup)
    const activeLinks = $('aside a[aria-current="page"]').toArray()

    expect(activeLinks.map(link => $(link).attr('href'))).toEqual([activeHref, activeHref])
    expect($('.console-location strong').text()).toBe(heading)
    expect($('.console-location span').first().text()).toBe(scope)
  })

  it('names Search & AI and Reviews in the sidebar and opens the Search & AI tab', () => {
    const community = navigationGroups.find(group => group.scope === 'community')!
    expect(community.items.map(item => item.label)).toEqual(expect.arrayContaining(['Reviews', 'Market, Search & AI']))
    const section = currentSection('/dashboard/propertyaudit')
    expect(section.activeTab).toBe('/dashboard/propertyaudit')
    expect(section.tabs?.map(tab => tab.label)).toEqual(['Competitors and pricing', 'Search & AI'])
  })
})
