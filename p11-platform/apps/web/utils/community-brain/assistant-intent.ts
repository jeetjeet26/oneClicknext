export const assistantSources = [
  ['search', 'Community knowledge'],
  ['campaigns', 'Campaign performance'],
  ['facts', 'Approved facts'],
  ['floorplans', 'Floor plans'],
  ['assets', 'Images and files'],
] as const
export type AssistantSource = (typeof assistantSources)[number][0]

export function suggestAssistantSource(query: string): AssistantSource {
  // An editable suggestion only. It never broadens the selected community scope.
  if (/\b(cpc|ctr|cpa|cpm|roas|cpl|click[- ]through|cost per (click|lead|conversion|acquisition)|clicks?|impressions?|conversions?|ad spend|spent|spend(ing)?|media budget)\b/i.test(query)) return 'campaigns'
  if (/\b(download|files?|logos?|photos?|images?|assets?|brochures?|videos?)\b/i.test(query)) return 'assets'
  if (/\b(campaigns?|ads?|paid (search|social|media)|google ads?|meta ads?|adverts?|advertising)\b/i.test(query)) return 'campaigns'
  if (/\bfloor[ -]?plans?\b/i.test(query)) return 'floorplans'
  if (/\b(approved facts?|pricing|specials?|prices?|rents?|incentives?)\b/i.test(query)) return 'facts'
  return 'search'
}
export function sourceLabel(value: AssistantSource) {
  return assistantSources.find(([source]) => source === value)![1]
}
