import { describe, it, expect } from 'vitest'
import { deliveryForJob, websiteInstructions, type DeliveryRelease } from './review-state'

const staging = { id: 'stage', websiteId: 'site', type: 'staging', url: 'https://stage.example.test' }
const production = { ...staging, id: 'prod', type: 'production', url: 'https://example.test' }
const targets = [staging, production]
const preview: DeliveryRelease = {
  id: 'P',
  jobId: 'A',
  targetId: staging.id,
  createdAt: '2026-01-01',
  state: 'succeeded',
  kind: 'preview',
  previewId: null,
  url: staging.url,
  qualityVerified: true,
}
const approval: DeliveryRelease = { ...preview, kind: 'approve', id: 'A1', previewId: 'P' }
const live: DeliveryRelease = { ...approval, kind: 'deploy', id: 'L', targetId: 'prod', url: production.url }

describe('website delivery status', () => {
  it.each(['running', 'uncertain', 'succeeded'])(
    'rejects a superseded preview when a newer staging job is %s',
    (state) => {
      const releases = [{ ...preview, id: 'P2', jobId: 'B', state }, approval, preview]
      const result = deliveryForJob({ targets, releases }, 'A')
      expect(result).toMatchObject({ superseded: true, owner: { jobId: 'B' } })
      expect(result.preview).toBeUndefined()
      expect(result.approval).toBeUndefined()
    },
  )
  it('does not transfer approval or preview across target changes', () => {
    expect(
      deliveryForJob(
        { targets: [{ ...staging, url: 'https://other.example.test' }], releases: [approval, preview] },
        'A',
      ).preview,
    ).toBeUndefined()
    expect(
      deliveryForJob({ targets, releases: [approval, { ...preview, id: 'P2' }, preview] }, 'A').approval,
    ).toBeUndefined()
    expect(
      deliveryForJob(
        { targets, releases: [{ ...preview, targetId: 'else', id: 'X', jobId: 'other' }, approval, preview] },
        'A',
      ).approval,
    ).toEqual(approval)
  })
  it('hides a preview and deployment when the server identifies a changed target with the same URL', () => {
    const releases = [{ ...live, matchesTarget: false }, approval, { ...preview, matchesTarget: false }]
    const result = deliveryForJob({ targets, releases }, 'A')
    expect(result.preview).toBeUndefined()
    expect(result.deployed).toBeUndefined()
    expect(result.approval).toBeUndefined()
  })
  it('distinguishes the live job from a new staging version', () => {
    const view = { targets, releases: [{ ...preview, id: 'P2', jobId: 'B' }, live, approval, preview] }
    expect(deliveryForJob(view, 'A').status).toBe('Live')
    expect(deliveryForJob(view, 'B').status).toBe('Awaiting review')
    expect(
      deliveryForJob({ ...view, releases: [{ ...live, id: 'L2', jobId: 'B' }, ...view.releases] }, 'A')
        .deployed,
    ).toBeUndefined()
    expect(deliveryForJob(null, 'A').status).toBe('Publication status unknown')
  })
  it('keeps reference, goals and optional instructions together without changing free-text revisions', () => {
    const original = { audience: '', action: '', reference: '', notes: '  Keep the logo.  ' }
    expect(websiteInstructions(original)).toEqual('Keep the logo.')
    expect(
      websiteInstructions({ ...original, audience: 'Visitors', action: 'Book', reference: 'Reference' }),
    ).toEqual('Audience: Visitors\nPrimary action: Book\nPreferred reference: Reference\nKeep the logo.')
  })
})
