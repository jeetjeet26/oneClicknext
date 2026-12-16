// Shared sites require a verified community landing-page mapping. Keep them
// out of the whole-site picker even before the first link or after unlinking.
export const sharedAnalyticsSources = new Set([
  '375923196', '351353605', // iFloorPlanner
  '387201270', // Dividend Homes
])
