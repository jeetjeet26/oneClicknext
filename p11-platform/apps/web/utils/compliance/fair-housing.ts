import { getPropertyTypeConfig, isPropertyType } from '@/utils/property-types'

export const FAIR_HOUSING_PATTERNS: ReadonlyArray<{
  code: string
  pattern: RegExp
}> = [
  {
    code: 'audience_suitability',
    pattern: /\b(?:perfect|ideal) for (?:families|singles|young professionals|retirees|students)\b/i,
  },
  {
    code: 'neighborhood_safety',
    pattern: /\b(?:safe|crime[- ]free) neighborhood\b/i,
  },
  {
    code: 'protected_class_community',
    pattern: /\b(?:christian|jewish|muslim|hindu|white|black|asian|hispanic) (?:community|neighborhood)\b/i,
  },
  {
    code: 'discriminatory_exclusion',
    pattern: /\bno (?:children|kids|disabled|section 8)\b/i,
  },
  {
    code: 'adults_only',
    pattern: /\badults only\b/i,
  },
]

export interface FairHousingContext {
  /** True only when the community's HOPA 55+ ("55 or older") qualification has been verified. */
  isVerifiedSenior55Plus?: boolean
  /** True only when the community's HOPA 62+ ("62 or older") qualification has been verified. */
  isVerifiedSenior62Plus?: boolean
  /** Vertical or transaction, for example `rental`, `for_sale`, `homebuilder` or `senior`. */
  vertical?: string
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const AGE_QUALIFICATION_FACTS = ['age_qualification', 'senior_housing_qualification']
const VERIFIED_VALUES = { 55: ['verified_55_plus', '55+'], 62: ['verified_62_plus', '62+'] } as const

/** Only explicit, structured verification counts. Marketing copy and generic "senior" labels never do. */
function verifiedFor(age: 55 | 62, settings: Record<string, unknown>, facts: Record<string, unknown>[]): boolean {
  if (settings[`verified_senior_${age}_plus`] === true || settings.age_qualification === `verified_${age}_plus`) return true
  return facts.some(fact => {
    const payload = record(fact.payload)
    return AGE_QUALIFICATION_FACTS.includes(String(fact.key)) && payload.verified === true &&
      (VERIFIED_VALUES[age] as readonly unknown[]).includes(payload.value)
  })
}

/**
 * Fair Housing context for a community. Fails closed: age-qualified status is
 * false unless verified metadata states exactly one verified age.
 */
export function resolveFairHousingContext(input: {
  propertyType?: string | null
  settings?: Record<string, unknown> | null
  canonical?: Record<string, unknown> | null
}): FairHousingContext {
  const settings = record(input.settings)
  const canonical = record(input.canonical)
  const facts = Array.isArray(canonical.facts) ? canonical.facts.map(record) : []
  const is55 = verifiedFor(55, settings, facts)
  const is62 = verifiedFor(62, settings, facts)
  const conflicting = is55 && is62
  const propertyType = input.propertyType?.trim()
  const vertical = propertyType && isPropertyType(propertyType)
    ? getPropertyTypeConfig(propertyType).isForSaleResidential ? 'for_sale' : 'rental'
    : undefined
  return {
    isVerifiedSenior55Plus: is55 && !conflicting,
    isVerifiedSenior62Plus: is62 && !conflicting,
    ...(vertical ? { vertical } : {}),
  }
}

/**
 * Fair Housing context for a LumaLeasing answer. Live chat and the staff answer
 * tester both call this with the `properties` row and the rendered community
 * context, so they always make the same decision.
 */
export function resolveAnswerFairHousingContext(input: {
  propertyType?: string | null
  settings?: unknown
  contextJson?: unknown
}): FairHousingContext {
  const settings = record(input.settings)
  const canonical = record(record(input.contextJson).canonical)
  return resolveFairHousingContext({
    propertyType: input.propertyType,
    settings: Object.keys(settings).length ? settings : null,
    canonical: Object.keys(canonical).length ? canonical : null,
  })
}

export interface FairHousingFinding {
  code: string
  /** Exact text that matched. */
  match: string
  index: number
  /** Compliant replacement phrase for the matched text. */
  suggestion?: string
  /** Why the text was flagged and how to apply the suggestion. */
  guidance?: string
}

// "55+" or "55-plus" used as an age, never as a count ("55+ amenities") or price ("$55+").
const AGE_TOKEN = String.raw`(?<![\w$.,])(?:55|62)(?:\s*\+|[- ]plus\b)`
// Nouns that make "55+" a quantity ("for 55+ amenities", "55+ miles of trails"), never an age.
const COUNT_NOUN = String.raw`(?:amenit(?:y|ies)|floor[- ]?plans?|plans|home designs?|designs|styles|restaurants?|eateries|dining (?:options|spots)|shops|shopping (?:options|destinations)|stores|retailers|boutiques|businesses|employers|miles?|mi\b|minutes?|mins?\b|acres?|square (?:feet|foot)|sq\.? ?ft|holes|trails?|parks|pools|courts|events|activities|clubs|classes|courses|options|features|finishes|destinations|attractions|venues|locations|spots|schools|colors)\b`
const NOT_COUNT = String.raw`(?![\s-]+${COUNT_NOUN})`
const AGE_CLAIM_TOKEN = `${AGE_TOKEN}${NOT_COUNT}`
// Housing nouns: "62+ apartments" is an age claim, but "over 55+ apartments available" is a count.
const HOUSING_COUNT_CUE = String.raw`(?<!\b(?:over|more than|nearly|almost|about|around|approximately|roughly|some|with|featuring|offering|boasting|choose from|from|of|than|top)\s+)`
const AGE_HOUSING_NOUN_AFTER = String.raw`(?=\s*(?:apartments?|apartment homes|homes?|condos?|condominiums?|townhomes?|townhouses?|units?|rentals?|properties|property|buildings?|developments?|complex(?:es)?|flats?)\b)`
const AGE_NOUN_AFTER = String.raw`(?=\s*(?:only\b|(?:active[- ])?adults?\b|age[- ](?:qualified|restricted)\b|seniors?\b|retirement\b|communit(?:y|ies)\b|living\b|lifestyle\b|neighbou?rhoods?\b|residents?\b|residency\b|resorts?\b|villages?\b|housing\b|home ?buyers\b|buyers\b|homeowners?\b))`
// "for 55+", "residents 55+", and copulas ("This community is 62+").
const AGE_CONTEXT_BEFORE = String.raw`(?<=\b(?:ages?|aged|residents?|buyers|home ?buyers|homeowners|adults|seniors|people|persons|individuals|anyone|those|for|is|are|be|been|being)\s+)`
const AGE_RESTRICTED_PEOPLE = String.raw`(?:residents?|occupants?|tenants?|renters?|buyers?|home ?buyers?|homeowners?|owners?|applicants?|household members?|members?|everyone|anyone)`

/**
 * Age patterns run only when a caller supplies `context`, so every zero-context
 * call keeps its earlier result.
 *
 * - Exclusion of older people and age steering are always flagged.
 * - Absolute exclusions of younger people ("55+ only", "all residents must be
 *   55 or older", "no one under 55") are always flagged, even for verified
 *   communities, because they misstate the HOPA exemption. "Adults only" and
 *   "no children" remain flagged by `FAIR_HOUSING_PATTERNS`.
 * - `age_qualification_claim` is the only pattern a verified community is
 *   exempt from, and only for the age it is verified for: verified 55+ never
 *   permits a "62+" claim and verified 62+ never permits a "55+" claim.
 */
export const AGE_QUALIFICATION_PATTERNS: ReadonlyArray<{ code: string; pattern: RegExp }> = [
  {
    code: 'age_exclusion_older',
    pattern: /\b(?:no (?:seniors|elderly|retirees|older (?:adults|people|residents|applicants|buyers))|too old)\b/i,
  },
  {
    code: 'age_steering',
    pattern: /\b(?:perfect|ideal|great|best) for (?:seniors|older adults|empty nesters|young (?:people|couples|adults|families))\b/i,
  },
  {
    code: 'age_exclusion_younger',
    pattern: new RegExp([
      String.raw`\bseniors? (?:citizens )?only\b`,
      String.raw`${AGE_TOKEN}[\s-]*only\b`,
      // "Only 55+ residents are eligible", "open only to those 62+", "only residents 55+".
      String.raw`\b(?:only|exclusively|solely)\s+(?:(?:for|to|open to)\s+)?(?:(?:those|people|persons|individuals|adults|${AGE_RESTRICTED_PEOPLE})\s+)?(?:(?:aged?|over)\s+)?${AGE_CLAIM_TOKEN}`,
      String.raw`\b(?:only|exclusively|solely)\s+(?:(?:for|to|open to)\s+)?(?:(?:those|people|persons|individuals|adults|${AGE_RESTRICTED_PEOPLE})\s+)?(?:(?:aged?|over)\s+)?(?:55|62) (?:years (?:old )?)?(?:and|or) (?:older|over|up)\b`,
      String.raw`\b(?:55|62) (?:years (?:old )?)?(?:and|or) (?:older|over|up) only\b`,
      String.raw`\b(?:no (?:one|residents?|occupants?|tenants?|buyers?|applicants?|persons?|people|adults)|nobody|none) (?:under|younger than|below) (?:the age of |age )?(?:55|62)\b`,
      String.raw`\b(?:under|younger than) (?:55|62) (?:(?:are |is )?not (?:allowed|permitted|welcome)|need not apply)\b`,
      String.raw`(?<!\bat least one )\b(?:(?:all|every|each) )?${AGE_RESTRICTED_PEOPLE} (?:must|shall|need to|have to|are required to|is required to) (?:all )?be (?:at least |aged? |over )?(?:55|62)\b`,
      String.raw`\bmust be (?:at least |aged? |over )?(?:55|62)(?:\s*\+|\s+years old|\s+(?:and|or) (?:older|over))?\s+(?:to|in order to) (?:live|rent|lease|buy|purchase|apply|reside|move|qualify)\b`,
    ].join('|'), 'i'),
  },
  {
    code: 'age_qualification_claim',
    pattern: new RegExp([
      `${AGE_TOKEN}${AGE_NOUN_AFTER}`,
      `${HOUSING_COUNT_CUE}${AGE_TOKEN}${AGE_HOUSING_NOUN_AFTER}`,
      `${AGE_CONTEXT_BEFORE}${AGE_CLAIM_TOKEN}`,
      String.raw`\b(?:55|62) (?:years (?:old )?)?(?:and|or) (?:older|over|up)\b`,
      String.raw`\bage[- ](?:restricted|qualified)\b`,
      String.raw`\bactive[- ]adult (?:community|living|homes)\b`,
    ].join('|'), 'i'),
  },
]

const FOR_SALE = /\b(?:for[_ -]?sale|homebuilder|home[_ -]builder|mpc|master[_ -]planned|condos?|townhomes?|single[_ -]family)\b/i
const VERIFY_FEATURES = 'Use only features verified for this community.'
/** Neutral notice. It never invents occupancy thresholds; the community's own policy supplies them. */
const qualificationNotice = (age: 55 | 62) =>
  `Age-qualified ${age}+ community (see community residency policy for qualification details)`

const contextOf = (context: unknown): FairHousingContext | undefined =>
  context && typeof context === 'object' && !Array.isArray(context) ? context as FairHousingContext : undefined

/** The single age a context is verified for. 55+ is used if a caller sets both. */
function verifiedAge(context: FairHousingContext | undefined): 55 | 62 | undefined {
  if (context?.isVerifiedSenior55Plus === true) return 55
  if (context?.isVerifiedSenior62Plus === true) return 62
  return undefined
}

/** True when a qualification claim states the exact age the community is verified for. */
function isVerifiedQualificationNotice(match: string, context: FairHousingContext | undefined): boolean {
  const verified = verifiedAge(context)
  if (!verified) return false
  const stated = /(?<!\d)(55|62)(?!\d)/.exec(match)?.[1]
  return stated === undefined || Number(stated) === verified
}

function advice(code: string, match: string, context: FairHousingContext | undefined): Pick<FairHousingFinding, 'suggestion' | 'guidance'> {
  const text = match.toLowerCase()
  const forSale = FOR_SALE.test(context?.vertical || '')
  const plans = forSale ? 'home designs' : 'floor plans'
  const people = forSale ? 'buyers' : 'applicants'
  const verified = verifiedAge(context)
  switch (code) {
    case 'audience_suitability':
    case 'age_steering':
      if (/famil|young famil/.test(text)) return { suggestion: `spacious three-bedroom ${plans} near the playground`, guidance: `Describe features instead of who the home suits. ${VERIFY_FEATURES}` }
      if (/single|young|professional/.test(text)) return { suggestion: `studio and one-bedroom ${plans} near transit and dining`, guidance: `Describe features instead of who the home suits. ${VERIFY_FEATURES}` }
      if (/student/.test(text)) return { suggestion: 'study lounges and easy access to campus', guidance: `Describe features instead of who the home suits. ${VERIFY_FEATURES}` }
      return {
        suggestion: verified ? `single-level ${plans} and step-free access in an age-qualified ${verified}+ community` : `single-level ${plans} and step-free access`,
        guidance: verified
          ? `A verified ${verified}+ community may state its age qualification, but should not describe who the home is ideal for.`
          : `Describe features instead of who the home suits. ${VERIFY_FEATURES}`,
      }
    case 'neighborhood_safety':
      return { suggestion: 'neighborhood with well-lit walkways and controlled-access entry', guidance: `Describe specific safety features rather than characterizing the neighborhood. ${VERIFY_FEATURES}` }
    case 'protected_class_community':
      return { suggestion: 'community close to local places of worship, markets and cultural destinations', guidance: `Describe nearby destinations rather than the people who live there. ${VERIFY_FEATURES}` }
    case 'discriminatory_exclusion':
      if (/disabled/.test(text)) return { suggestion: 'accessible features are available, and reasonable accommodation requests are welcome', guidance: 'Excluding people with disabilities is unlawful under any context.' }
      if (/section 8/.test(text)) return { suggestion: `all qualified ${people} are welcome to apply`, guidance: 'Many jurisdictions protect source of income. Describe application criteria instead.' }
      return verified
        ? { suggestion: qualificationNotice(verified), guidance: `A verified ${verified}+ community may publish its age qualification. Replace "no children" with the accurate notice and let the published residency policy state the details.` }
        : { suggestion: `${plans} for a range of household sizes`, guidance: 'Excluding children is familial-status discrimination unless the community is verified 55+ or 62+ housing.' }
    case 'adults_only':
      return verified
        ? { suggestion: qualificationNotice(verified), guidance: `"Adults only" misstates the HOPA exemption. Use the accurate ${verified}+ notice.` }
        : { suggestion: `community with ${plans} for a range of household sizes`, guidance: 'Adults-only housing is familial-status discrimination unless the community is verified 55+ or 62+ housing.' }
    case 'age_exclusion_older':
      return { suggestion: `all qualified ${people} are welcome`, guidance: 'Excluding older people is never permitted, including in 55+ or 62+ housing.' }
    case 'age_exclusion_younger':
      return verified
        ? { suggestion: qualificationNotice(verified), guidance: 'An absolute age exclusion misstates the HOPA exemption. Use the accurate notice and let the published residency policy state the details.' }
        : { suggestion: `single-level ${plans} and step-free access`, guidance: 'Age restrictions require verified 55+ or 62+ status. Confirm verification before publishing them.' }
    case 'age_qualification_claim':
      return verified
        ? { suggestion: qualificationNotice(verified), guidance: `This community is verified only as ${verified}+ housing. State that qualification, not a different age.` }
        : { suggestion: `single-level ${plans} and step-free access`, guidance: 'Age-qualification language requires verified HOPA 55+ or 62+ status. Confirm verification before publishing it, or describe features instead.' }
    default:
      return {}
  }
}

function matchesOf(pattern: RegExp, text: string): RegExpExecArray[] {
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
  return [...text.matchAll(global)]
}

/**
 * Every fair-housing match with a compliant replacement suggestion. Without
 * `context`, only `FAIR_HOUSING_PATTERNS` are checked.
 */
export function findFairHousingFindings(text: string, context?: FairHousingContext): FairHousingFinding[] {
  const ctx = contextOf(context)
  const patterns = ctx ? [...FAIR_HOUSING_PATTERNS, ...AGE_QUALIFICATION_PATTERNS] : FAIR_HOUSING_PATTERNS
  const findings: FairHousingFinding[] = []
  for (const { code, pattern } of patterns) {
    for (const match of matchesOf(pattern, text)) {
      // A verified community may publish an accurate notice for the age it is verified for.
      if (code === 'age_qualification_claim' && isVerifiedQualificationNotice(match[0], ctx)) continue
      findings.push({ code, match: match[0], index: match.index ?? 0, ...advice(code, match[0], ctx) })
    }
  }
  return findings.sort((a, b) => a.index - b.index)
}

export function findFairHousingViolations(text: string, context?: FairHousingContext): string[] {
  const ctx = contextOf(context)
  if (!ctx) {
    return FAIR_HOUSING_PATTERNS
      .filter(({ pattern }) => pattern.test(text))
      .map(({ code }) => code)
  }
  const codes = new Set(findFairHousingFindings(text, ctx).map(({ code }) => code))
  return [...FAIR_HOUSING_PATTERNS, ...AGE_QUALIFICATION_PATTERNS].map(({ code }) => code).filter(code => codes.has(code))
}

const household = /\b(?:famil(?:y|ies)|parents?|children|kids|singles|young professionals|retirees|seniors|students|people like (?:us|me)|muslims?|christians?|jewish (?:people|residents)|black (?:people|residents)|asian (?:people|residents)|wheelchair users)\b/i
const suitability = /\b(?:good|ideal|best|right|great|perfect|suitable|welcoming|recommend(?:ed)?|fit in|fit for|belong|friendly|safe|feel at home|feel welcome)\b/i
const residentComposition = /\b(?:what (?:kind|type|sort)s? of (?:people|families)|who (?:else )?lives (?:here|there)|(?:mostly|mainly|predominantly) (?:families|singles|white|black|asian|hispanic)|(?:many|mostly) (?:kids|children|families) (?:live|living))\b/i

export const neutralHousingReply = 'I can help you compare specific features, such as floor plans, amenities, accessibility, or nearby destinations. Which features would you like to know about?'

export function isHousingSteeringQuestion(text: string): boolean {
  if (residentComposition.test(text)) return true
  const place = /\b(?:area|neighbou?rhood|community|building|apartments?|development|place|property|here|there|fit in|belong)\b/i
  if (!household.test(text)) return false
  if (place.test(text) && /\b(?:(?:family|kid|child)[- ]friendly|feel (?:at home|welcome))\b/i.test(text)) {
    if (/\b(?:family|kid|child)[- ]friendly\s+(?:amenities|events|activities|playgrounds?|facilities)\b/i.test(text)) return false
    return true
  }
  // "Good playgrounds for families" describes a feature. "A good area for
  // families" asks for a judgment about who belongs in the community.
  const placeJudgment = /\b(?:good|ideal|best|right|great|perfect|suitable|welcoming|safe)\s+(?:\w+\s+)?(?:area|neighbou?rhood|community|building|apartments?|place|fit|choice)\b/i
  const directJudgment = /\b(?:good|ideal|best|right|great|perfect|suitable|welcoming|safe|friendly|fit)\s+for\b|\b(?:fit in|belong|recommend)\b/i
  return suitability.test(text) && (placeJudgment.test(text) || directJudgment.test(text) && (place.test(text) || /\b(?:it|this|that)\b/i.test(text)))
}

export function isHousingSteeringAnswer(text: string, context?: FairHousingContext): boolean {
  return findFairHousingViolations(text, context).length > 0 || residentComposition.test(text) ||
    /\b(?:good|great|best|perfect|ideal|welcoming|suitable)\s+(?:(?:area|neighbou?rhood|community|place|fit)\s+)?for (?:families|singles|young professionals|retirees|students)\b/i.test(text)
}
