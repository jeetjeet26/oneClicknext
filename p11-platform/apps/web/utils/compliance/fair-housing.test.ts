import { describe, expect, it } from 'vitest'
import { FAIR_HOUSING_PATTERNS, findFairHousingFindings, findFairHousingViolations, isHousingSteeringAnswer, resolveAnswerFairHousingContext, resolveFairHousingContext } from './fair-housing'

const legacy = (text: string) => FAIR_HOUSING_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ code }) => code)
const verified = { isVerifiedSenior55Plus: true }
const verified62 = { isVerifiedSenior62Plus: true }
const NOTICE_55 = 'Age-qualified 55+ community (see community residency policy for qualification details)'
const NOTICE_62 = 'Age-qualified 62+ community (see community residency policy for qualification details)'
const INVENTED_THRESHOLD = /at least one|80\s*%|percent|each occupied home/i

describe('backward compatibility without context', () => {
  const samples = [
    'Perfect for families and close to schools.',
    'A safe neighborhood with a Christian community nearby. No kids. Adults only.',
    'No section 8 or disabled applicants.',
    'A 55+ active adult community. No seniors. Seniors only. Too old.',
    'Ideal for seniors and great for empty nesters.',
    'Two-bedroom floor plans near the park.',
  ]

  it.each(samples)('returns the original codes for %s', text => {
    expect(findFairHousingViolations(text)).toEqual(legacy(text))
    expect(findFairHousingViolations(text, undefined)).toEqual(legacy(text))
  })

  it('does not run age checks or flag lawful copy without context', () => {
    expect(findFairHousingViolations('A 55+ community. No seniors.')).toEqual([])
    expect(findFairHousingFindings('A 55+ community. No seniors.')).toEqual([])
    expect(findFairHousingViolations('Two-bedroom floor plans near the park.')).toEqual([])
  })

  it('ignores a non-object context passed positionally', () => {
    const text = 'Seniors only. Perfect for families.'
    expect(['x'].map((_, i) => findFairHousingViolations(text, i as never))[0]).toEqual(legacy(text))
  })

  it('keeps answer screening unchanged without context', () => {
    expect(isHousingSteeringAnswer('Yes, this is a great area for families.')).toBe(true)
    expect(isHousingSteeringAnswer('The property has a playground and two-bedroom floor plans.')).toBe(false)
    expect(isHousingSteeringAnswer('Seniors only.')).toBe(false)
  })
})

describe('findFairHousingFindings suggestions', () => {
  it('rewrites family steering as a floor plan feature', () => {
    const [finding] = findFairHousingFindings('This home is perfect for families.')
    expect(finding).toMatchObject({ code: 'audience_suitability', match: 'perfect for families', index: 13, suggestion: 'spacious three-bedroom floor plans near the playground' })
    expect(finding.guidance).toContain('verified')
  })

  it('uses home designs and buyers for for-sale verticals', () => {
    expect(findFairHousingFindings('Ideal for families', { vertical: 'homebuilder' })[0].suggestion).toBe('spacious three-bedroom home designs near the playground')
    expect(findFairHousingFindings('No section 8', { vertical: 'for_sale' })[0].suggestion).toBe('all qualified buyers are welcome to apply')
  })

  it.each([
    ['Ideal for young professionals', 'audience_suitability', 'studio and one-bedroom floor plans near transit and dining'],
    ['Perfect for students', 'audience_suitability', 'study lounges and easy access to campus'],
    ['Perfect for retirees', 'audience_suitability', 'single-level floor plans and step-free access'],
    ['A crime-free neighborhood', 'neighborhood_safety', 'neighborhood with well-lit walkways and controlled-access entry'],
    ['A Jewish neighborhood', 'protected_class_community', 'community close to local places of worship, markets and cultural destinations'],
    ['No children', 'discriminatory_exclusion', 'floor plans for a range of household sizes'],
    ['No disabled tenants', 'discriminatory_exclusion', 'accessible features are available, and reasonable accommodation requests are welcome'],
    ['No section 8', 'discriminatory_exclusion', 'all qualified applicants are welcome to apply'],
    ['Adults only', 'adults_only', 'community with floor plans for a range of household sizes'],
  ])('suggests a compliant rewrite for %s', (text, code, suggestion) => {
    const findings = findFairHousingFindings(text)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ code, match: expect.any(String), suggestion })
    expect(findings[0].guidance).toBeTruthy()
  })

  it('reports every occurrence in reading order', () => {
    const findings = findFairHousingFindings('Adults only. No kids. Perfect for singles. No kids again.')
    expect(findings.map(f => [f.code, f.match])).toEqual([
      ['adults_only', 'Adults only'],
      ['discriminatory_exclusion', 'No kids'],
      ['audience_suitability', 'Perfect for singles'],
      ['discriminatory_exclusion', 'No kids'],
    ])
  })

  it('leaves the shared patterns stateless', () => {
    findFairHousingFindings('No kids. No kids.')
    for (const { pattern } of FAIR_HOUSING_PATTERNS) expect(pattern.flags).not.toContain('g')
    expect(findFairHousingViolations('No kids')).toEqual(['discriminatory_exclusion'])
  })
})

describe('55+ context', () => {
  it('allows an accurate age-qualification notice for a verified community', () => {
    const text = 'A 55+ active adult community. At least one resident must be 55 or older.'
    expect(findFairHousingViolations(text, verified)).toEqual([])
    expect(findFairHousingFindings(text, verified)).toEqual([])
  })

  it('flags age-qualification claims when verification is absent', () => {
    for (const context of [{}, { isVerifiedSenior55Plus: false }, { vertical: 'senior' }]) {
      const findings = findFairHousingFindings('An age-restricted 55+ community', context)
      expect(findings.map(f => f.code)).toEqual(['age_qualification_claim', 'age_qualification_claim'])
      expect(findings[0].guidance).toContain('verified HOPA 55+')
    }
    expect(findFairHousingViolations('Homes for buyers 62 and older', {})).toEqual(['age_qualification_claim'])
  })

  it('rewrites adults-only and no-children wording as the neutral verified notice', () => {
    const findings = findFairHousingFindings('Adults only, no children.', verified)
    expect(findings.map(f => f.code)).toEqual(['adults_only', 'discriminatory_exclusion'])
    for (const finding of findings) expect(finding.suggestion).toBe(NOTICE_55)
  })

  it('treats absolute younger-age exclusions as inaccurate even when verified', () => {
    const [finding] = findFairHousingFindings('No one under 55.', verified)
    expect(finding.code).toBe('age_exclusion_younger')
    expect(finding.suggestion).toContain('55+ community')
    expect(findFairHousingFindings('Seniors only', {})[0]).toMatchObject({ code: 'age_exclusion_younger', suggestion: 'single-level floor plans and step-free access' })
  })

  it('never exempts discriminatory language for a verified community', () => {
    const text = 'No seniors over the cap. Too old to apply? Ideal for young couples. No disabled residents. No section 8. A Muslim community. Safe neighborhood.'
    expect(findFairHousingViolations(text, verified)).toEqual([
      'neighborhood_safety', 'protected_class_community', 'discriminatory_exclusion', 'age_exclusion_older', 'age_steering',
    ])
    const steering = findFairHousingFindings('Perfect for seniors', verified)[0]
    expect(steering).toMatchObject({ code: 'age_steering' })
    expect(steering.suggestion).toContain('single-level floor plans')
    expect(steering.guidance).toContain('should not describe who the home is ideal for')
    expect(findFairHousingFindings('Perfect for young families', verified)[0].suggestion).toBe('spacious three-bedroom floor plans near the playground')
  })

  it('forwards context to answer screening', () => {
    expect(isHousingSteeringAnswer('Seniors only.', {})).toBe(true)
    expect(isHousingSteeringAnswer('This is a 55+ community.', verified)).toBe(false)
    expect(isHousingSteeringAnswer('This is a 55+ community.', {})).toBe(true)
  })

  it('does not treat dollar figures or plan names as age claims', () => {
    expect(findFairHousingViolations('Plan 155+ upgrades, $55+ fees, homes 1,955 square feet', {})).toEqual([])
  })
})

describe('55+ and 62+ verification are distinct', () => {
  it('does not let verified 55+ exempt a 62+ claim', () => {
    const findings = findFairHousingFindings('A 62+ community', verified)
    expect(findings.map(f => [f.code, f.match])).toEqual([['age_qualification_claim', '62+']])
    expect(findings[0].suggestion).toBe(NOTICE_55)
    expect(findFairHousingViolations('Homes for residents 62 and older', verified)).toEqual(['age_qualification_claim'])
  })

  it('does not let verified 62+ exempt a 55+ claim', () => {
    expect(findFairHousingViolations('A 55+ community', verified62)).toEqual(['age_qualification_claim'])
    expect(findFairHousingFindings('A 55+ community', verified62)[0].suggestion).toBe(NOTICE_62)
  })

  it('permits the matching notice for each verified age', () => {
    expect(findFairHousingViolations('A 62+ community for residents 62 and older', verified62)).toEqual([])
    expect(findFairHousingViolations('An age-qualified 62+ community', verified62)).toEqual([])
    expect(findFairHousingViolations('Age-restricted 55-plus living', verified)).toEqual([])
  })
})

describe('absolute age exclusions are flagged even when verified', () => {
  it.each([
    ['55+ only', '55+ only'],
    ['Homes are 55 and older only.', '55 and older only'],
    ['All residents must be 55 or older.', 'All residents must be 55'],
    ['Every buyer must be at least 55.', 'Every buyer must be at least 55'],
    ['You must be 55 or older to live here.', 'must be 55 or older to live'],
    ['No one under 55.', 'No one under 55'],
    ['No residents under the age of 55.', 'No residents under the age of 55'],
    ['Seniors only', 'Seniors only'],
  ])('flags %s', (text, match) => {
    for (const context of [verified, verified62, {}]) {
      const findings = findFairHousingFindings(text, context).filter(f => f.code === 'age_exclusion_younger')
      expect(findings.map(f => f.match)).toEqual([match])
    }
    const [finding] = findFairHousingFindings(text, verified).filter(f => f.code === 'age_exclusion_younger')
    expect(finding.suggestion).toBe(NOTICE_55)
    expect(finding.suggestion).not.toMatch(INVENTED_THRESHOLD)
  })

  it.each([
    ['Adults only', 'adults_only'],
    ['No children', 'discriminatory_exclusion'],
  ])('still flags %s', (text, code) => {
    for (const context of [verified, verified62]) {
      expect(findFairHousingViolations(text, context)).toEqual([code])
    }
    expect(findFairHousingFindings(text, verified62)[0].suggestion).toBe(NOTICE_62)
  })

  it('permits truthful HOPA qualification notices under verified 55+', () => {
    for (const text of [
      '55+ active adult community',
      'Age-qualified 55+ community',
      'An age-restricted community for homebuyers 55 and older.',
      'A 55-plus lifestyle with a clubhouse.',
    ]) {
      expect(findFairHousingViolations(text, verified)).toEqual([])
    }
  })

  it('does not treat the HOPA "at least one resident" description as an absolute exclusion', () => {
    expect(findFairHousingViolations('At least one resident must be 55 or older.', verified)).toEqual([])
  })
})

describe('non-age quantities are not age claims', () => {
  it.each([
    '55+ amenities',
    'Choose from 55+ floor plans.',
    '55+ restaurants nearby',
    '62+ acres of open space',
    'Over 55+ home designs available',
    'Plan 155+ upgrades, $55+ fees, 1,955 square feet',
  ])('does not flag %s', text => {
    for (const context of [{}, verified, verified62]) expect(findFairHousingViolations(text, context)).toEqual([])
  })
})

describe('suggestions never invent occupancy thresholds', () => {
  it('uses the neutral notice for every verified rewrite', () => {
    const text = 'Adults only. No kids. No one under 55. 55+ only. Perfect for seniors. A 62+ community.'
    for (const finding of findFairHousingFindings(text, verified)) {
      expect(finding.suggestion ?? '').not.toMatch(INVENTED_THRESHOLD)
      expect(finding.guidance ?? '').not.toMatch(INVENTED_THRESHOLD)
    }
  })
})

describe('Wave 1 re-check: age context, 62+, exclusion wording and quantity exceptions', () => {
  it('flags a 62+ claim after a copula under verified 55+', () => {
    expect(findFairHousingViolations('This community is 62+.', verified)).toEqual(['age_qualification_claim'])
    expect(findFairHousingFindings('This community is 62+.', verified)[0]).toMatchObject({ match: '62+', suggestion: NOTICE_55 })
    expect(findFairHousingViolations('This community is 55+.', verified)).toEqual([])
  })

  it('flags a 62+ housing-noun claim under verified 55+', () => {
    expect(findFairHousingViolations('62+ apartments', verified)).toEqual(['age_qualification_claim'])
    expect(findFairHousingViolations('55+ apartments', verified)).toEqual([])
    expect(findFairHousingViolations('Over 55+ apartments available', {})).toEqual([])
  })

  it('flags hyphenated "55+-only" wording under verified 55+', () => {
    expect(findFairHousingViolations('55+-only community', verified)).toContain('age_exclusion_younger')
    expect(findFairHousingFindings('55+-only community', verified).find(f => f.code === 'age_exclusion_younger')?.match).toBe('55+-only')
    expect(findFairHousingViolations('A 55-plus-only village', verified)).toContain('age_exclusion_younger')
  })

  it('flags a leading "Only 55+" exclusion under verified 55+', () => {
    expect(findFairHousingViolations('Only 55+ residents are eligible.', verified)).toContain('age_exclusion_younger')
    expect(findFairHousingViolations('Only residents 55 and older may apply', verified)).toContain('age_exclusion_younger')
    expect(findFairHousingViolations('open only to those 62+', verified62)).toContain('age_exclusion_younger')
  })

  it.each([{}, { isVerifiedSenior55Plus: false }])('does not flag "55+" used as a count without verification (%o)', context => {
    expect(findFairHousingViolations('Join us for 55+ amenities', context)).toEqual([])
    for (const text of [
      'Choose from 55+ floor plans', 'for 55+ floor plans', '55+ restaurants nearby', 'Browse 55+ shops',
      'Trails stretch for 55+ miles', 'The clubhouse is 55+ minutes away',
    ]) expect(findFairHousingViolations(text, context)).toEqual([])
    // Age wording with the same token is still flagged.
    expect(findFairHousingViolations('Homes for 55+ adults', context)).toEqual(['age_qualification_claim'])
  })

  it('keeps zero-context calls unchanged for every new case', () => {
    for (const text of ['This community is 62+.', '62+ apartments', '55+-only community', 'Only 55+ residents are eligible.', 'Join us for 55+ amenities']) {
      expect(findFairHousingViolations(text)).toEqual(legacy(text))
      expect(findFairHousingViolations(text)).toEqual([])
    }
  })
})

describe('resolveFairHousingContext', () => {
  const closed = { isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: false }

  it('fails closed without verified metadata', () => {
    expect(resolveFairHousingContext({})).toEqual(closed)
    expect(resolveFairHousingContext({ settings: null, canonical: null, propertyType: null })).toEqual(closed)
    expect(isHousingSteeringAnswer('This is a 55+ community.', resolveFairHousingContext({}))).toBe(true)
  })

  it('accepts explicit verified 55+ and 62+ settings for that age only', () => {
    const v55 = resolveFairHousingContext({ settings: { verified_senior_55_plus: true } })
    expect(v55).toEqual({ isVerifiedSenior55Plus: true, isVerifiedSenior62Plus: false })
    expect(resolveFairHousingContext({ settings: { age_qualification: 'verified_55_plus' } })).toEqual(v55)
    const v62 = resolveFairHousingContext({ settings: { age_qualification: 'verified_62_plus' } })
    expect(v62).toEqual({ isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: true })
    expect(resolveFairHousingContext({ settings: { verified_senior_62_plus: true } })).toEqual(v62)
    expect(isHousingSteeringAnswer('This is a 55+ community.', v55)).toBe(false)
    expect(isHousingSteeringAnswer('This is a 55+ community.', v62)).toBe(true)
  })

  it('accepts only structured verified canonical facts', () => {
    const fact = (key: string, payload: Record<string, unknown>) => ({ canonical: { facts: [{ key, payload }] } })
    expect(resolveFairHousingContext(fact('age_qualification', { verified: true, value: '55+' })).isVerifiedSenior55Plus).toBe(true)
    expect(resolveFairHousingContext(fact('senior_housing_qualification', { verified: true, value: 'verified_62_plus' })).isVerifiedSenior62Plus).toBe(true)
    expect(resolveFairHousingContext(fact('age_qualification', { verified: false, value: '55+' }))).toEqual(closed)
    expect(resolveFairHousingContext(fact('age_qualification', { verified: 'true', value: '55+' }))).toEqual(closed)
    expect(resolveFairHousingContext(fact('marketing', { verified: true, value: '55+' }))).toEqual(closed)
  })

  it('never infers verification from free-text copy or generic senior labels', () => {
    expect(resolveFairHousingContext({
      propertyType: 'senior',
      settings: { verified_senior_55_plus: 'true', age_qualification: '55+', description: 'A verified 55+ active adult community' },
      canonical: { facts: [{ key: 'age_qualification', payload: { value: 'Verified 55+ senior living' } }, { key: 'description', payload: { verified: true, value: '55+' } }] },
    })).toMatchObject(closed)
  })

  it('fails closed when metadata claims both ages', () => {
    expect(resolveFairHousingContext({ settings: { verified_senior_55_plus: true, verified_senior_62_plus: true } })).toEqual(closed)
  })

  it('maps known property types to a vertical', () => {
    expect(resolveFairHousingContext({ propertyType: 'multifamily' }).vertical).toBe('rental')
    expect(resolveFairHousingContext({ propertyType: 'single_family' }).vertical).toBe('for_sale')
    expect(resolveFairHousingContext({ propertyType: 'castle' }).vertical).toBeUndefined()
    expect(resolveFairHousingContext({ propertyType: '' }).vertical).toBeUndefined()
  })
})

describe('resolveAnswerFairHousingContext', () => {
  const fact = (value: string) => ({ key: 'age_qualification', payload: { value, verified: true } })
  it('verifies from settings alone, from canonical facts in contextJson, and fails closed on conflict', () => {
    expect(resolveAnswerFairHousingContext({ settings: { verified_senior_55_plus: true } })).toMatchObject({ isVerifiedSenior55Plus: true, isVerifiedSenior62Plus: false })
    expect(resolveAnswerFairHousingContext({ contextJson: { canonical: { facts: [fact('62+')] } } })).toMatchObject({ isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: true })
    expect(resolveAnswerFairHousingContext({ settings: { verified_senior_55_plus: true }, contextJson: { canonical: { facts: [fact('62+')] } } }))
      .toMatchObject({ isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: false })
    expect(resolveAnswerFairHousingContext({ settings: 'bad', contextJson: null })).toMatchObject({ isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: false })
  })
})
