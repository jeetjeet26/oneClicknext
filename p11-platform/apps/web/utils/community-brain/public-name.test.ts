import { describe, expect, it } from 'vitest'
import { safePublicName } from './public-name'

describe('public community names', () => {
  it.each([' TEST - Harborlight Commons (Onboarding QA)', 'Harborlight - FICTIONAL QA COMMUNITY', 'demo', 'QA_only', 'A\nB', ' ', null, false, 'a'.repeat(201)])('rejects unsafe labels %s', value => {
    expect(safePublicName(value)).toBeNull()
  })
  it('preserves ordinary names, including punctuation and embedded letter sequences', () => {
    expect(safePublicName('  Démonte & Westgate  ')).toBe('Démonte & Westgate')
    expect(safePublicName('The Latest')).toBe('The Latest')
  })
})
