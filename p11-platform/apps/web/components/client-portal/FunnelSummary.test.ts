import {createElement} from 'react'
import {it,expect} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import type {Funnel} from '@/utils/delivery/contracts'
import {FunnelSummary} from './FunnelSummary'
const older:Funnel={definition:'inquiry-cohort-v1',start:'2026-12-01',end:'2026-12-16',inquiries:1,booked:1,attended:0,applications:0,leases:0,reportedRecords:1,lastOutcomeUpdate:null,limitations:'',sources:[]}
const current:Funnel={...older,definition:'inquiry-cohort-v2',contracts:1,closings:0,visitActivity:{bookings:2,scheduled:1,attended:0},salesActivity:{contracts:2,closings:1}}
it('separates bookings made and visits on both reporting screens and preserves earlier snapshots',()=>{
  const modern=renderToStaticMarkup(createElement(FunnelSummary,{current,scope:'for_sale'}))
  for(const label of ['From inquiry to closing','Bookings made','Visits scheduled','Visits attended','Contracts signed','Sales closed','Appointments booked']) expect(modern).toContain(label)
  expect(modern).not.toContain('Leases')
  const prior=renderToStaticMarkup(createElement(FunnelSummary,{current:older,scope:'rental'}))
  expect(prior).toContain('earlier report')
  expect(prior).not.toContain('Bookings made')
})
it('words an absent record as unreported or unrecorded instead of printing zero',()=>{
  const html=renderToStaticMarkup(createElement(FunnelSummary,{current:{...current,reportedRecords:0,attended:0,closings:0,salesActivity:{contracts:2,closings:0}},previous:{...current,booked:0},scope:'for_sale'}))
  expect(html).toContain('None reported')
  expect(html).toContain('None recorded')
  expect(html).toContain('None recorded in the previous period')
  expect(html).toContain('No outcomes have been reported yet.')
  expect(html).not.toMatch(/>0</)
  const updated=renderToStaticMarkup(createElement(FunnelSummary,{current:{...current,lastOutcomeUpdate:'2026-12-15T18:00:00Z'},scope:'for_sale'}))
  expect(updated).toContain('last updated Dec 15, 2026')
})
