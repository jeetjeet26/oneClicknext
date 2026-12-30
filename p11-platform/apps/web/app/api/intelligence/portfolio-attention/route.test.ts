import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const mocks = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('@/utils/intelligence/portfolio-attention', () => ({ readPortfolioAttention: mocks.read }))
import { IntelligenceError } from '@/utils/intelligence/store'
import { InventoryError } from '@/utils/knowledge/inventory'
import { BrainError } from '@/utils/community-brain/contracts'
import { completedPeriod } from '@/utils/analytics/reporting-period'
import { GET } from './route'
const request = (query = '') => new NextRequest('http://localhost/api/intelligence/portfolio-attention' + query)
beforeEach(() => { vi.clearAllMocks(); mocks.read.mockResolvedValue({ items: [], summary: {} }) })

it('defaults to the last 30 completed days and returns a private result', async () => {
  const response = await GET(request())
  const { start, end } = completedPeriod(30)
  expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(mocks.read).toHaveBeenCalledExactlyOnceWith(start, end)
})
it('accepts an explicit valid range', async () => {
  expect((await GET(request('?start=2026-10-01&end=2026-10-31'))).status).toBe(200)
  expect(mocks.read).toHaveBeenCalledWith('2026-10-01', '2026-10-31')
})
it('rejects a partial, reversed, invalid or over-long range', async () => {
  for (const query of ['?start=2026-10-01', '?end=2026-10-01', '?start=2026-10-31&end=2026-10-01', '?start=bad&end=2026-10-01', '?start=2024-01-01&end=2026-01-01']) {
    const response = await GET(request(query))
    expect(response.status).toBe(400); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  }
  expect(mocks.read).not.toHaveBeenCalled()
})
it('preserves access statuses and redacts unexpected failures', async () => {
  mocks.read.mockRejectedValueOnce(new IntelligenceError('Workspace access is unavailable.', 403))
  expect((await GET(request())).status).toBe(403)
  mocks.read.mockRejectedValueOnce(new InventoryError('Unauthorized', 401))
  expect((await GET(request())).status).toBe(401)
  mocks.read.mockRejectedValueOnce(new IntelligenceError('Workspace access changed. Refresh this view.', 409))
  expect((await GET(request())).status).toBe(409)
  for (const status of [401, 403, 409]) {
    mocks.read.mockRejectedValueOnce(new BrainError('Community permissions changed. Start a new request.', status))
    expect((await GET(request())).status).toBe(status)
  }
  mocks.read.mockRejectedValueOnce(new Error('postgres://secret'))
  const response = await GET(request())
  expect(response.status).toBe(503); expect(JSON.stringify(await response.json())).not.toContain('secret')
})
