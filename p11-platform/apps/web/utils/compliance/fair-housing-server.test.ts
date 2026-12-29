import { beforeEach, expect, it, vi } from 'vitest'
const maybeSingle = vi.hoisted(() => vi.fn())
const eq = vi.hoisted(() => vi.fn())
vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: () => ({ from: (table: string) => { const q = { select: () => q, eq: (...args: unknown[]) => { eq(table, ...args); return q }, maybeSingle }; return q } }),
}))
import { loadPropertyFairHousingContext } from './fair-housing-server'
beforeEach(() => vi.resetAllMocks())
it('reads the property record and resolves verified status', async () => {
  maybeSingle.mockResolvedValue({ data: { property_type: 'multifamily', settings: { verified_senior_55_plus: true } }, error: null })
  expect(await loadPropertyFairHousingContext('p1')).toMatchObject({ isVerifiedSenior55Plus: true, isVerifiedSenior62Plus: false, vertical: 'rental' })
  expect(eq).toHaveBeenCalledWith('properties', 'id', 'p1')
})
it('fails closed on errors, missing rows and thrown clients', async () => {
  maybeSingle.mockResolvedValueOnce({ data: null, error: { message: 'x' } })
  expect(await loadPropertyFairHousingContext('p1')).toEqual({ isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: false })
  maybeSingle.mockResolvedValueOnce({ data: null, error: null })
  expect(await loadPropertyFairHousingContext('p1')).toEqual({ isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: false })
  const broken = { from: () => { throw new Error('no table') } }
  expect(await loadPropertyFairHousingContext('p1', null, broken as never)).toEqual({ isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: false })
})
it('never lets canonical facts grant verified age status when the property record is unavailable', async () => {
  const fact = (value: string) => ({ facts: [{ key: 'age_qualification', payload: { verified: true, value } }] })
  const unverified = { isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: false }
  for (const canonical of [fact('verified_55_plus'), fact('verified_62_plus'), fact('55+'), fact('62+')]) {
    maybeSingle.mockResolvedValueOnce({ data: null, error: { message: 'read failed' } })
    expect(await loadPropertyFairHousingContext('p1', canonical)).toEqual(unverified)
    maybeSingle.mockResolvedValueOnce({ data: null, error: null })
    expect(await loadPropertyFairHousingContext('p1', canonical)).toEqual(unverified)
    const throwing = { from: () => { throw new Error('connection lost') } }
    expect(await loadPropertyFairHousingContext('p1', canonical, throwing as never)).toEqual(unverified)
    const rejecting = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => { throw new Error('timeout') } }) }) }) }
    expect(await loadPropertyFairHousingContext('p1', canonical, rejecting as never)).toEqual(unverified)
  }
})
it('still honours canonical facts alongside a readable trusted property record', async () => {
  maybeSingle.mockResolvedValueOnce({ data: { property_type: 'multifamily', settings: {} }, error: null })
  expect(await loadPropertyFairHousingContext('p1', { facts: [{ key: 'age_qualification', payload: { verified: true, value: 'verified_55_plus' } }] })).toMatchObject({ isVerifiedSenior55Plus: true, isVerifiedSenior62Plus: false })
})
