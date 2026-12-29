import { describe, expect, it } from 'vitest'
import {
  CONTENT_CONTRACT_VERSION,
  findUnsupportedClaims,
  PLATFORM_CAPTION_LIMITS,
  revisionContentSchema,
  validateVariant,
  validateVariantWithContext,
  variantSchema,
  type ContentVariant,
} from './content-contract'

function makeVariant(overrides: Partial<ContentVariant> = {}): ContentVariant {
  return variantSchema.parse({
    platform: 'facebook',
    caption: 'A great day at the community pool.',
    ...overrides,
  })
}

describe('validateVariant', () => {
  it('accepts a simple valid text variant', () => {
    expect(validateVariant(makeVariant())).toEqual([])
  })

  it('flags captions exceeding the platform limit including hashtags', () => {
    const variant = makeVariant({
      platform: 'x',
      caption: 'a'.repeat(PLATFORM_CAPTION_LIMITS.x - 5),
      hashtags: ['apartmentliving'],
    })
    const issues = validateVariant(variant)
    expect(issues.map((issue) => issue.code)).toContain('caption_too_long')
  })

  it('flags too many hashtags for the platform', () => {
    const variant = makeVariant({
      platform: 'x',
      caption: 'short',
      hashtags: ['one', 'two', 'three', 'four', 'five', 'six'],
    })
    expect(validateVariant(variant).map((issue) => issue.code)).toContain('too_many_hashtags')
  })

  it('requires media for instagram and tiktok', () => {
    for (const platform of ['instagram', 'tiktok'] as const) {
      const issues = validateVariant(makeVariant({ platform }))
      expect(issues.map((issue) => issue.code)).toContain('media_required')
    }
  })

  it('flags text format when media is attached', () => {
    const variant = makeVariant({
      mediaUrls: ['https://cdn.example.com/photo.jpg'],
      contentFormat: 'text',
    })
    expect(validateVariant(variant).map((issue) => issue.code)).toContain('format_media_mismatch')
  })

  it('flags media formats without media', () => {
    const variant = makeVariant({ contentFormat: 'image' })
    expect(validateVariant(variant).map((issue) => issue.code)).toContain('missing_media_for_format')
  })

  it('rejects non-https media urls', () => {
    const variant = makeVariant({
      mediaUrls: ['http://cdn.example.com/photo.jpg'],
      contentFormat: 'image',
    })
    expect(validateVariant(variant).map((issue) => issue.code)).toContain('insecure_media_url')
  })

  it('blocks deterministic Fair Housing risk language', () => {
    const issues = validateVariant(makeVariant({
      caption: 'A safe neighborhood perfect for young professionals.',
    }))
    expect(issues.map((issue) => issue.code)).toContain(
      'fair_housing_audience_suitability'
    )
    expect(issues.map((issue) => issue.code)).toContain(
      'fair_housing_neighborhood_safety'
    )
  })

  it('requires carousel depth and video accessibility plans', () => {
    const carousel = validateVariant(makeVariant({
      contentFormat: 'carousel',
      mediaUrls: ['https://cdn.example.com/one.jpg'],
      altText: 'One carousel image',
    }))
    expect(carousel.map((issue) => issue.code)).toContain(
      'carousel_requires_multiple_assets'
    )

    const reel = validateVariant(makeVariant({
      contentFormat: 'reel',
      mediaUrls: ['https://cdn.example.com/reel.mp4'],
    }))
    expect(reel.map((issue) => issue.code)).toContain('video_storyboard_required')
    expect(reel.map((issue) => issue.code)).toContain('video_subtitles_required')
  })
})

describe('findUnsupportedClaims', () => {
  it('returns sensitive claims without citations', () => {
    const unsupported = findUnsupportedClaims([
      { text: 'Rents start at $1,200', type: 'pricing', citations: [] },
      {
        text: 'One month free',
        type: 'concession',
        citations: [{ sourceType: 'structured_offer', sourceId: 'offer-1' }],
      },
      { text: 'We love our residents', type: 'general', citations: [] },
    ])
    expect(unsupported).toHaveLength(1)
    expect(unsupported[0].type).toBe('pricing')
  })
})

describe('revisionContentSchema', () => {
  it('parses a full revision and defaults the contract version', () => {
    const parsed = revisionContentSchema.parse({
      conceptSummary: 'Pool season kickoff',
      variants: [
        {
          platform: 'instagram',
          caption: 'Pool season is here.',
          mediaUrls: ['https://cdn.example.com/pool.jpg'],
          contentFormat: 'image',
        },
      ],
    })
    expect(parsed.contractVersion).toBe(CONTENT_CONTRACT_VERSION)
    expect(parsed.claims).toEqual([])
  })

  it('rejects a revision without variants', () => {
    const result = revisionContentSchema.safeParse({
      conceptSummary: 'Empty',
      variants: [],
    })
    expect(result.success).toBe(false)
  })
})

describe('validateVariantWithContext', () => {
  it('fails closed without a context and appends the compliant suggestion', () => {
    const variant = makeVariant({ caption: 'Perfect for families. A 55+ community.' })
    const issues = validateVariant(variant).filter((issue) => issue.code.startsWith('fair_housing_'))
    expect(issues.map((issue) => issue.code)).toEqual(['fair_housing_audience_suitability', 'fair_housing_age_qualification_claim'])
    expect(issues[0].message).toContain('Consider: "spacious three-bedroom floor plans near the playground"')
  })

  it('checks age qualification against the supplied context', () => {
    const variant = makeVariant({ caption: 'A 55+ community with a pool.' })
    const codes = (context: Parameters<typeof validateVariantWithContext>[1]) =>
      validateVariantWithContext(variant, context).map((issue) => issue.code)
    expect(codes({})).toContain('fair_housing_age_qualification_claim')
    expect(codes({ isVerifiedSenior55Plus: true })).not.toContain('fair_housing_age_qualification_claim')
    expect(validateVariant(variant).map((issue) => issue.code)).toContain('fair_housing_age_qualification_claim')
    expect(validateVariant(variant, { isVerifiedSenior55Plus: true }).map((issue) => issue.code)).not.toContain('fair_housing_age_qualification_claim')
    expect(validateVariant(variant, { isVerifiedSenior62Plus: true }).map((issue) => issue.code)).toContain('fair_housing_age_qualification_claim')
  })
})

describe('Fair Housing screening covers every publishable field', () => {
  const claim = 'Welcome to our 55+ community'
  const fields: Array<[string, Partial<ContentVariant>]> = [
    ['caption', { caption: claim }],
    ['overlayText', { overlayText: [claim] }],
    ['subtitleText', { subtitleText: claim }],
    ['storyboard[].overlayText', { storyboard: [{ index: 0, description: 'Pool at sunset', overlayText: claim }] }],
    ['hashtags', { hashtags: [claim] }],
  ]
  const codes = (overrides: Partial<ContentVariant>, context?: Parameters<typeof validateVariant>[1]) =>
    validateVariant(makeVariant(overrides), context).map((issue) => issue.code)

  it.each(fields)('blocks an unverified 55+ claim in %s', (_field, overrides) => {
    expect(codes(overrides)).toContain('fair_housing_age_qualification_claim')
    expect(codes(overrides, { isVerifiedSenior62Plus: true })).toContain('fair_housing_age_qualification_claim')
  })

  it.each(fields)('allows the same 55+ claim in %s for a verified 55+ community', (_field, overrides) => {
    expect(codes(overrides, { isVerifiedSenior55Plus: true })).not.toContain('fair_housing_age_qualification_claim')
  })

  it('does not treat ordinary hashtags as age claims or merge phrases across fields', () => {
    expect(codes({ hashtags: ['55pluscommunity', 'poolday'] }).filter((code) => code.startsWith('fair_housing_'))).toEqual([])
    expect(codes({ caption: 'Join us for 55', hashtags: ['plus'] }).filter((code) => code.startsWith('fair_housing_'))).toEqual([])
  })

  it('screens each field independently so adjacent fields cannot hide or create a finding', () => {
    const fairHousing = (overrides: Partial<ContentVariant>, context?: Parameters<typeof validateVariant>[1]) =>
      codes(overrides, context).filter((code) => code.startsWith('fair_housing_'))
    // Unverified: the 55+ claim must be caught even though the next field starts with a word.
    expect(fairHousing({ caption: 'For residents 55+', callToAction: 'Amenities include a pool' }).length).toBeGreaterThan(0)
    // Verified 55+: the adjacent CTA must not pair with the caption into an exclusionary phrase.
    expect(fairHousing({ caption: 'Our community is 55+', callToAction: 'Only a few homes remain' }, { isVerifiedSenior55Plus: true })).toEqual([])
  })
})
