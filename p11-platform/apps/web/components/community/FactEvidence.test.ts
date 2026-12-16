import { createElement } from 'react'
import { expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { FactEvidence } from './FactEvidence'
import type { Document } from '@/utils/intelligence/contracts'

it('opens private brand books through the current community and preserves unrelated source links',()=>{
  const url='https://project.supabase.co/storage/v1/object/public/brand-assets/other/brand-book.pdf?download=1'
  const document={property_id:'current-community',payload:{field:'source_urls',value:'Brand guide '+url+' and https://example.org',sourceUrl:url,source:'Brand guide',
    origin:'staff',visibility:'internal',observedAt:'2026-01-01',effectiveFrom:null,effectiveTo:null,reviewAfter:'2027-01-01',confidence:null}}
  const record=document as unknown as Document
  const html=renderToStaticMarkup(createElement(FactEvidence,{record,canApprove:false,busy:false,onApprove:()=>{}}))
  expect(html).toContain('Open Brand Book')
  expect(html).toContain('href="/dashboard/brandforge/current-community"')
  expect(html).not.toContain('supabase.co')
  expect(html).toContain('https://example.org')
})
