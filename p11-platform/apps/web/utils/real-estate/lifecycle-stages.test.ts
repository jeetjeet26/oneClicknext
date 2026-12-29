import { describe, expect, it } from 'vitest'
import { leadRecordCommand } from '@/utils/leads/record-contracts'
import { leadStage } from '@/utils/leads/lead-queue'
import {
  STORED_LEAD_STATUSES,
  buildToRentPreset,
  formatStageLabel,
  getLifecyclePipeline,
  resolveUsableTransaction,
  stageForStatus,
} from './lifecycle-stages'

const id = '00000000-0000-4000-8000-000000000001'
const statusCommand = (status: string) => leadRecordCommand.safeParse({ propertyId: id, expectedActorId: id, id, operation: 'status', leadId: id, revision: 1, status, reason: '' })

describe('stored status alignment', () => {
  it('uses exactly the statuses the lead record contract accepts', () => {
    for (const status of STORED_LEAD_STATUSES) expect(statusCommand(status).success).toBe(true)
    for (const status of ['applied', 'application', 'moved_in', 'reserved', 'contract', 'closed']) expect(statusCommand(status).success).toBe(false)
  })

  it('maps every stage status onto a stored status and covers every open status once', () => {
    for (const kind of ['rental', 'for_sale', 'unknown'] as const) {
      const mapped = getLifecyclePipeline(kind).stages.flatMap(stage => stage.statuses)
      for (const status of mapped) expect(STORED_LEAD_STATUSES).toContain(status)
      expect(new Set(mapped).size).toBe(mapped.length)
    }
    expect(getLifecyclePipeline('rental').stages.flatMap(stage => stage.statuses).sort()).toEqual(['contacted', 'leased', 'new', 'tour_booked', 'toured'])
  })
})

describe('getLifecyclePipeline', () => {
  it('orders rental stages Inquiry to Move-In', () => {
    expect(getLifecyclePipeline('rental').stages.map(stage => stage.label)).toEqual(['Inquiry', 'Tour', 'Application', 'Lease', 'Move-In'])
  })

  it('orders for-sale stages Inquiry to Closing', () => {
    const pipeline = getLifecyclePipeline('for_sale')
    expect(pipeline.kind).toBe('for_sale')
    expect(pipeline.stages.map(stage => stage.label)).toEqual(['Inquiry', 'Appointment', 'Reservation', 'Contract', 'Closing'])
  })

  it.each(['homebuilder', 'MPC', 'master-planned', 'condos'])('treats %s as for-sale', vertical => expect(getLifecyclePipeline(vertical).kind).toBe('for_sale'))
  it.each(['multifamily', 'btr', 'rental', 'commercial_lease', 'care_services', 'destination_booking'])('uses the rental pipeline for %s', transaction => expect(getLifecyclePipeline(transaction).kind).toBe('rental'))

  it.each(['unknown', 'informational', null, undefined, '', 'castle'])('uses the neutral pipeline for %s', transaction => {
    const pipeline = getLifecyclePipeline(transaction)
    expect(pipeline.kind).toBe('neutral')
    expect(pipeline.stages.map(stage => stage.label)).toEqual(['Inquiry', 'Follow-Up', 'Visit', 'Outcome'])
  })

  it('never uses rental or sale vocabulary in the neutral pipeline', () => {
    const labels = getLifecyclePipeline('unknown').stages.map(stage => stage.label).join(' ')
    expect(labels).not.toMatch(/lease|move-in|application|tour|contract|closing|reservation|appointment/i)
  })
})

describe('formatStageLabel', () => {
  it('labels rental statuses', () => {
    expect(formatStageLabel('new', 'rental')).toBe('Inquiry')
    expect(formatStageLabel('contacted', 'rental')).toBe('Inquiry')
    expect(formatStageLabel('tour_booked', 'rental')).toBe('Tour')
    expect(formatStageLabel('toured', 'rental')).toBe('Tour')
    expect(formatStageLabel('leased', 'rental')).toBe('Lease')
    expect(formatStageLabel('lost', 'rental')).toBe('Lost')
  })

  it('labels for-sale statuses without presenting a lease as a sale', () => {
    expect(formatStageLabel('tour_booked', 'for_sale')).toBe('Appointment')
    expect(formatStageLabel('toured', 'for_sale')).toBe('Appointment')
    expect(formatStageLabel('leased', 'for_sale')).toBe('Lease on file')
    expect(leadStage('leased', 'for_sale')).toBe('Lease on file')
    expect(formatStageLabel('lost', 'for_sale')).toBe('Lost')
  })

  it('labels unknown and informational communities neutrally', () => {
    for (const transaction of ['unknown', 'informational', undefined]) {
      expect(formatStageLabel('new', transaction)).toBe('Inquiry')
      expect(formatStageLabel('contacted', transaction)).toBe('Follow-Up')
      expect(formatStageLabel('tour_booked', transaction)).toBe('Visit')
      expect(formatStageLabel('toured', transaction)).toBe('Visit')
      expect(formatStageLabel('leased', transaction)).toBe('Outcome')
      expect(formatStageLabel('lost', transaction)).toBe('Lost')
    }
    expect(stageForStatus('toured', 'informational')?.key).toBe('visit')
  })

  it('reports an unrecognized status instead of guessing', () => {
    expect(formatStageLabel('applied', 'rental')).toBe('Unknown stage')
    expect(formatStageLabel(undefined, 'rental')).toBe('Unknown stage')
    expect(stageForStatus('applied', 'rental')).toBeNull()
    expect(stageForStatus('toured', 'for_sale')?.key).toBe('appointment')
  })
})

describe('buildToRentPreset', () => {
  it('rents homes with the rental pipeline and returns a fresh object', () => {
    const preset = buildToRentPreset()
    expect(preset).toMatchObject({ vertical: 'build_to_rent', transaction: 'rental', offeringNoun: 'rental homes' })
    expect(preset.pipeline.stages.map(stage => stage.key)).toEqual(['inquiry', 'tour', 'application', 'lease', 'move_in'])
    expect(buildToRentPreset()).not.toBe(preset)
  })
})

describe('resolveUsableTransaction', () => {
  it('uses an explicit transaction without review', () => {
    expect(resolveUsableTransaction('for_sale')).toMatchObject({ transaction: 'for_sale', source: 'explicit', reviewRecommended: false })
    expect(resolveUsableTransaction({ transaction: 'rental', property_type: 'single_family' })).toMatchObject({ transaction: 'rental', source: 'explicit' })
  })

  it('uses onboarding and the vertical profile', () => {
    expect(resolveUsableTransaction({ settings: { onboarding: { transaction: 'for_sale' } } })).toMatchObject({ transaction: 'for_sale', source: 'community_model', reviewRecommended: false })
    expect(resolveUsableTransaction({ operating_model: 'rental', property_type: 'condo' })).toMatchObject({ transaction: 'rental', source: 'community_model' })
  })

  it('lets a build-to-rent vertical outrank a single-family property type', () => {
    expect(resolveUsableTransaction({ vertical: 'BTR', property_type: 'single_family' })).toMatchObject({ transaction: 'rental', source: 'vertical', reviewRecommended: false })
    expect(resolveUsableTransaction({ vertical: 'homebuilder' })).toMatchObject({ transaction: 'for_sale', source: 'vertical' })
    expect(resolveUsableTransaction('mpc')).toMatchObject({ transaction: 'for_sale', source: 'vertical' })
  })

  it('infers from the legacy property type', () => {
    expect(resolveUsableTransaction({ property_type: 'master_planned' })).toMatchObject({ transaction: 'for_sale', source: 'property_type', reviewRecommended: false })
    expect(resolveUsableTransaction({ propertyType: 'multifamily' })).toMatchObject({ transaction: 'rental', source: 'property_type', reviewRecommended: false })
  })

  it('keeps lease-like purposes usable with an advisory review', () => {
    const result = resolveUsableTransaction({ transaction: 'commercial_lease', property_type: 'multifamily' })
    expect(result).toMatchObject({ transaction: 'rental', source: 'explicit', reviewRecommended: true })
    expect(result.reason).toContain('commercial lease')
    expect(resolveUsableTransaction({ settings: { onboarding: { transaction: 'care_services' } } })).toMatchObject({ transaction: 'rental', reviewRecommended: true })
  })

  it.each([
    [undefined, 'default'], [null, 'default'], [{}, 'default'], [{ property_type: 'mixed_use' }, 'default'], [{ property_type: 'castle' }, 'default'],
    [{ settings: { onboarding: { transaction: 'unknown' } }, property_type: 'single_family' }, 'community_model'],
    ['unknown', 'explicit'],
  ])(
    'never blocks and uses neutral labels when the purpose is unknown: %j',
    (input, source) => {
      const result = resolveUsableTransaction(input as Parameters<typeof resolveUsableTransaction>[0])
      expect(result.transaction).toBe('unknown')
      expect(result.pipeline.kind).toBe('neutral')
      expect(result.pipeline.stages.map(stage => stage.label)).toEqual(['Inquiry', 'Follow-Up', 'Visit', 'Outcome'])
      expect(result.source).toBe(source)
      expect(result.reviewRecommended).toBe(true)
      expect(result.reason).toContain('neutral stage labels')
    },
  )

  it('uses the neutral pipeline for an informational purpose without requiring review', () => {
    for (const input of ['informational', { settings: { onboarding: { transaction: 'informational' } } }, { operating_model: 'informational', property_type: 'multifamily' }]) {
      const result = resolveUsableTransaction(input as Parameters<typeof resolveUsableTransaction>[0])
      expect(result).toMatchObject({ transaction: 'informational', reviewRecommended: false, reason: null })
      expect(result.pipeline.kind).toBe('neutral')
      expect(result.pipeline.stages.map(stage => stage.key)).toEqual(['inquiry', 'follow_up', 'visit', 'outcome'])
    }
  })

  it.each(['single_family', 'multifamily'])('preserves an explicit unknown transaction over a %s property type', propertyType => {
    const NEUTRAL_PIPELINE = getLifecyclePipeline('unknown')
    for (const input of [
      { transaction: 'unknown', property_type: propertyType },
      { transaction: 'Unknown', propertyType },
      { settings: { onboarding: { transaction: 'unknown' } }, property_type: propertyType },
    ]) {
      const result = resolveUsableTransaction(input)
      expect(result.transaction).toBe('unknown')
      expect(result.pipeline).toEqual(NEUTRAL_PIPELINE)
      expect(result.pipeline.kind).toBe('neutral')
      expect(result.reviewRecommended).toBe(true)
      expect(result.reason).toContain('neutral stage labels')
    }
    expect(resolveUsableTransaction({ transaction: 'unknown', property_type: 'single_family' })).toMatchObject({ transaction: 'unknown', source: 'explicit', reviewRecommended: true })
    expect(resolveUsableTransaction({ transaction: 'unknown', property_type: 'multifamily' })).toMatchObject({ transaction: 'unknown', source: 'explicit', reviewRecommended: true })
  })

  it('preserves an explicit or onboarding informational transaction over the property type', () => {
    for (const input of [
      { transaction: 'informational', property_type: 'single_family' },
      { settings: { onboarding: { transaction: 'informational' } }, property_type: 'multifamily' },
    ]) {
      expect(resolveUsableTransaction(input)).toMatchObject({ transaction: 'informational', reviewRecommended: false, pipeline: getLifecyclePipeline('unknown') })
    }
  })

  it('still infers from the property type when no transaction is set', () => {
    expect(resolveUsableTransaction({ property_type: 'single_family' })).toMatchObject({ transaction: 'for_sale', source: 'property_type', reviewRecommended: false })
    expect(resolveUsableTransaction({ property_type: 'multifamily' })).toMatchObject({ transaction: 'rental', source: 'property_type', reviewRecommended: false })
  })

  it.each(['unknown', 'informational', ' Unknown ', 'INFORMATIONAL'])('keeps an onboarding %j transaction over a conflicting operating model or vertical profile', answer => {
    const expected = answer.trim().toLowerCase()
    for (const input of [
      { settings: { onboarding: { transaction: answer } }, operating_model: 'rental', property_type: 'multifamily' },
      { settings: { onboarding: { transaction: answer } }, operatingModel: 'for_sale', property_type: 'single_family' },
      { settings: { onboarding: { transaction: answer } }, operating_model: 'commercial_lease', vertical: 'homebuilder' },
    ]) {
      expect(resolveUsableTransaction(input)).toMatchObject({ transaction: expected, source: 'community_model', pipeline: getLifecyclePipeline('unknown') })
    }
  })
})
