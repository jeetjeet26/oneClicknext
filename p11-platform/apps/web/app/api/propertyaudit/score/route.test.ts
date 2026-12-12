import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const readMeasurementsMock = vi.fn()
vi.mock('@/utils/propertyaudit/read-measurements', () => ({readMeasurements:readMeasurementsMock}))

const authGetUserMock = vi.fn()
const createClientMock = vi.fn()
const validatePropertyAccessMock = vi.fn()

vi.mock('@/utils/supabase/server', () => ({
  createClient: createClientMock,
}))

vi.mock('@/utils/services/auth-guard', () => ({
  validatePropertyAccess: validatePropertyAccessMock,
}))

function makeNextRequest(url: string): NextRequest {
  const request = new Request(url) as NextRequest
  Object.defineProperty(request, 'nextUrl', {
    value: new URL(url),
    configurable: true,
  })
  return request
}

describe('propertyaudit score route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    createClientMock.mockResolvedValue({
      auth: { getUser: authGetUserMock },
      from: vi.fn(),
    })
  })

  it('returns 401 when unauthenticated', async () => {
    authGetUserMock.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const { GET } = await import('./route')
    const response = await GET(
      makeNextRequest('http://localhost/api/propertyaudit/score?propertyId=property-1')
    )

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' })
  })

  it('returns 403 when property access is denied', async () => {
    authGetUserMock.mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    })
    validatePropertyAccessMock.mockResolvedValue({
      authorized: false,
      error: 'Forbidden',
    })

    const { GET } = await import('./route')
    const response = await GET(
      makeNextRequest('http://localhost/api/propertyaudit/score?propertyId=property-1')
    )

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ error: 'Forbidden' })
  })

  it.each([true,false])('keeps opposite movements separate and withholds a changed baseline (comparable %s)', async (comparable) => {
    authGetUserMock.mockResolvedValue({data: {user: {id: 'user-1'}}, error: null})
    validatePropertyAccessMock.mockResolvedValue({authorized: true})
    const sample = (id:string, current:boolean) => {
      const questions = [
        {id:'a', text:'What is Epoca?', type:'branded', weight:1},
        {id:'b', text:'New homes near Otay Ranch', type:'category', weight:1.2},
      ]
      return {
        run: {id, surface:'chatgpt', started_at:current ? '2026-09-15' : '2026-08-01', model_name:comparable || current ? 'model-a' : 'model-b'},
        job: {snapshot: {property:{name:'Epoca'},config:{}}}, scores: [],
        items: questions.map(query=>({query, answerId:id+query.id, state:'completed'})),
        answers: questions.map(query=>({answer:{id:id+query.id, query_id:query.id, presence:query.id==='a' ? !current : current,
          llm_rank:null, link_rank:null, sov:null, flags:[], answer_summary:'Measured result.'}, citations:[]})),
      }
    }
    readMeasurementsMock.mockResolvedValue({state:'ready', runs:[sample('latest',true), sample('prior',false)]})
    const {GET} = await import('./route')
    const response = await GET(makeNextRequest('http://localhost/api/propertyaudit/score?propertyId=property-1'))
    const {score} = await response.json()
    expect(score).toMatchObject({brandedRecognitionPct:0, discoveryMentionPct:100})
    expect(score.evidence.basis).toMatchObject({brand:{answers:1,mentions:0},discovery:{answers:1,mentions:1}})
    if (comparable) {
      expect(score.evidence.previous).toMatchObject({brand:100,discovery:0,runs:[{id:'prior',date:'2026-08-01'}]})
      expect(score.trend).toMatchObject({direction:'up',metric:'discoveryMentionPct'})
    } else {
      expect(score.evidence.previous).toBeNull()
      expect(score.trend).toBeNull()
    }
  })

  it('recomputes branded and discovery rates from collapsed v1 answers', async () => {
    authGetUserMock.mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    })
    validatePropertyAccessMock.mockResolvedValue({
      authorized: true,
    })

    const thenable = (data: unknown) => {
      const builder: Record<string, unknown> = {}
      const self = () => builder
      builder.select = vi.fn(self)
      builder.eq = vi.fn(self)
      builder.order = vi.fn(self)
      builder.limit = vi.fn(self)
      builder.in = vi.fn(self)
      builder.single = () => Promise.resolve({ data, error: null })
      builder.then = (resolve: (value: { data: unknown; error: null }) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve({ data, error: null }).then(resolve, reject)
      return builder
    }

    createClientMock.mockResolvedValue({
      auth: { getUser: authGetUserMock },
      from: vi.fn((table: string) => {
        if (table === 'geo_runs') {
          return thenable([
            {
              id: 'run-chatgpt',
              surface: 'chatgpt',
              started_at: '2026-08-20T00:00:00.000Z',
              geo_scores: [{ overall_score: 40, visibility_pct: 50, avg_llm_rank: 1, avg_link_rank: null, avg_sov: null, breakdown: null }],
            },
            {
              id: 'run-claude',
              surface: 'claude',
              started_at: '2026-08-20T00:00:00.000Z',
              geo_scores: [{ overall_score: 19, visibility_pct: 90, avg_llm_rank: 1, avg_link_rank: null, avg_sov: null, breakdown: null }],
            },
          ])
        }
        if (table === 'properties') {
          return thenable({ name: 'Epoca' })
        }
        if (table === 'geo_queries') {
          return thenable([
            { id: 'q-branded', text: 'What is Epoca?', type: 'branded', weight: 1, run_count: 1 },
            { id: 'q-discovery', text: 'Luxury homes in Otay Ranch', type: 'category', weight: 1.2, run_count: 1 },
          ])
        }
        return thenable([
          {
            id: 'a1',
            run_id: 'run-chatgpt',
            query_id: 'q-branded',
            presence: true,
            llm_rank: 1,
            link_rank: null,
            sov: null,
            flags: [],
            created_at: '2026-08-20T00:00:00.000Z',
            answer_summary: 'Epoca is a community.',
            geo_queries: { id: 'q-branded', text: 'What is Epoca?', type: 'branded', weight: 1 },
            geo_citations: [],
          },
          {
            id: 'a2',
            run_id: 'run-chatgpt',
            query_id: 'q-discovery',
            presence: false,
            llm_rank: null,
            link_rank: null,
            sov: null,
            flags: [],
            created_at: '2026-08-20T00:00:00.000Z',
            answer_summary: 'Other communities.',
            geo_queries: { id: 'q-discovery', text: 'Luxury homes in Otay Ranch', type: 'category', weight: 1.2 },
            geo_citations: [],
          },
        ])
      }),
    })

    const client = await createClientMock()
    const {data:runs} = await client.from('geo_runs')
    const {data:answers} = await client.from('geo_answers')
    readMeasurementsMock.mockResolvedValue({state:'ready',scope:'Latest two completed runs per surface',runs:runs.map((run: {id:string;geo_scores:unknown[]}) => ({run,job:{snapshot:{property:{name:'Epoca'},config:{}}}, scores:run.geo_scores, answers:answers.filter((a:{run_id:string})=>a.run_id === run.id).map((answer: {geo_citations:unknown[]})=>({answer,citations:answer.geo_citations})), items:answers.filter((a:{run_id:string})=>a.run_id === run.id).map((a:{id:string;geo_queries:unknown})=>({answerId:a.id,query:a.geo_queries}))}))})

    const { GET } = await import('./route')
    const response = await GET(
      makeNextRequest('http://localhost/api/propertyaudit/score?propertyId=property-1')
    )
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.score.brandedRecognitionPct).toBe(100)
    expect(body.score.discoveryMentionPct).toBe(0)
    expect(body.score.surfaceSummaries.find((item: { surface: string }) => item.surface === 'chatgpt')?.measured).toBe(true)
    expect(body.score.surfaceSummaries.find((item: { surface: string }) => item.surface === 'gemini')?.measured).toBe(false)
    expect(body.score.surfaces.claude).toBeDefined()
  })
})
