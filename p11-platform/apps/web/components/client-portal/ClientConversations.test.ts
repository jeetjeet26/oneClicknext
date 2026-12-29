import { load } from 'cheerio'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ClientConversations, NoChatbotNotice } from './ClientConversations'

vi.mock('next/navigation', () => ({
  usePathname: () => '/client/conversations',
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/app/auth/actions', () => ({ signOut: async () => {} }))

type Brand = Parameters<typeof ClientConversations>[0]
const render = (brand: Brand = {}) => load(renderToStaticMarkup(createElement(ClientConversations, brand)))
const notice = (brandName?: string | null) =>
  load(renderToStaticMarkup(createElement(NoChatbotNotice, { brandName })))('p').text()
const helper = ($: ReturnType<typeof render>) =>
  $('main > p').toArray().map(p => $(p).text().replace(/\s+/g, ' ')).find(text => text.startsWith('Read-only'))

describe('conversation branding', () => {
  it('keeps the P11 wording when no agency is supplied', () => {
    for (const brandName of [undefined, null, '', '  ']) {
      const $ = render({ brandName })
      expect($('.console-brand').attr('aria-label')).toBe('P11 client home')
      expect(helper($)).toBe('Read-only chat history. Your P11 team manages replies and chatbot settings.')
      expect($('.portal-footer span').first().text()).toBe('P11 · Real estate marketing. Amplified.')
      expect(notice(brandName)).toBe('LumaLeasing is not configured for your assigned properties. Your P11 team can help.')
    }
  })

  it('replaces P11 across the header, helper text and footer', () => {
    const $ = render({ brandName: ' Northline ' })
    expect($('.console-brand').attr('aria-label')).toBe('Northline client home')
    expect($('.console-brand strong').text()).toBe('Northline')
    expect(helper($)).toBe('Read-only chat history. Your Northline team manages replies and chatbot settings.')
    expect($('.portal-footer span').first().text()).toBe('Northline · Real estate marketing')
    expect($.html()).not.toContain('P11')
    expect(notice('Northline')).toBe('LumaLeasing is not configured for your assigned properties. Your Northline team can help.')
  })

  it('passes only a safe agency logo to the header', () => {
    const logo = (brandLogoUrl: string) => render({ brandName: 'Northline', brandLogoUrl })('.console-brand img')
    expect(logo('https://cdn.example.com/logo.png').attr('src')).toBe('https://cdn.example.com/logo.png')
    expect(logo('/brand/logo.svg').attr('src')).toBe('/brand/logo.svg')
    expect(logo('javascript:alert(1)')).toHaveLength(0)
  })
})
