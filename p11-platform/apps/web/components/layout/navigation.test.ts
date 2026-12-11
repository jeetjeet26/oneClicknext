import { load } from 'cheerio'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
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
})
