import { load } from 'cheerio'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { ClientPortalHeader, safeLogo } from './ClientPortalHeader'

vi.mock('@/app/auth/actions', () => ({ signOut: async () => {} }))

const render = (props: Partial<ComponentProps<typeof ClientPortalHeader>> = {}) =>
  load(renderToStaticMarkup(createElement(ClientPortalHeader, {
    view: 'overview', hasConversations: false, href: (path: string) => path, ...props,
  })))

it('keeps P11 branding when no agency brand is supplied', () => {
  for (const props of [{}, { brandName: ' ', brandLogoUrl: null }, { brandName: null }]) {
    const $ = render(props)
    expect($('.console-brand').attr('aria-label')).toBe('P11 client home')
    expect($('.console-brand .p11-logo')).toHaveLength(1)
    expect($('.console-brand strong').text()).toBe('Client workspace')
    expect($('.portal-account small').text()).toBe('Your P11 workspace')
  }
})

it('replaces P11 branding with the agency name and logo', () => {
  const $ = render({ brandName: 'Northline', brandLogoUrl: 'https://cdn.example.com/logo.svg' })
  expect($('.console-brand img').attr('src')).toBe('https://cdn.example.com/logo.svg')
  expect($('.console-brand').attr('aria-label')).toBe('Northline client home')
  expect($('.portal-header').html()).not.toContain('P11')
})

it('falls back to an initial when the logo is missing or its address is unsafe', () => {
  for (const brandLogoUrl of [null, 'javascript:alert(1)', 'http://example.com/a.png', '//example.com/a.png']) {
    const $ = render({ brandName: 'Northline', brandLogoUrl })
    expect($('.console-brand img')).toHaveLength(0)
    expect($('.console-brand [aria-hidden="true"]').text()).toBe('N')
  }
})

it('labels shared market and review pages', () => {
  const $ = render({ products: ['reporting', 'marketvision', 'reviewflow'] })
  expect($('.portal-nav a').toArray().map(link => $(link).text()))
    .toEqual(['Home', 'Results', 'Properties', 'Reports', 'Market', 'Reviews'])
})

it.each([
  ['/brand/logo.svg', '/brand/logo.svg'],
  ['/logo.png?v=2', '/logo.png?v=2'],
  ['https://cdn.example.com/logo.svg', 'https://cdn.example.com/logo.svg'],
  [' HTTPS://CDN.example.com/a.png?w=2 ', 'https://cdn.example.com/a.png?w=2'],
  ['https://cdn.example.com/@team/logo.png', 'https://cdn.example.com/@team/logo.png'],
])('accepts the logo address %j', (url, expected) => {
  expect(safeLogo(url)).toBe(expected)
  expect(render({ brandName: 'Northline', brandLogoUrl: url })('.console-brand img').attr('src')).toBe(expected)
})

it.each([
  undefined, null, '', ' ',
  'javascript:alert(1)', 'data:image/svg+xml,<svg/>', 'blob:https://example.com/a', 'http://example.com/a.png',
  '//example.com/a.png', '///example.com/a.png', '/a//b.png', '/\\example.com/a.png', '/a\\b.png', 'https:\\\\example.com',
  'https://user:pass@example.com/a.png', 'https://user@example.com/a.png', 'https://:pass@example.com/a.png',
  'https:example.com/a.png', 'https:/example.com/a.png', 'https:///example.com/a.png', 'https://', 'https://exa mple.com/a.png',
  'logo.png', './logo.png',
  '/\t/example.com/a.png', '/a\r.png', '/a\n.png', '/a\0.png', '/a\x7f.png', '\n/a.png',
  'https://example.com/a\r\n.png', 'https://example.com/\ta.png', 'https://example.com/a.png\0', 'java\nscript:alert(1)',
])('refuses the logo address %j', (url) => {
  expect(safeLogo(url)).toBeNull()
  expect(render({ brandName: 'Northline', brandLogoUrl: url })('.console-brand img')).toHaveLength(0)
})
