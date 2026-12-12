// Resolve path-bound records before a general query hint. A website id is not a property id.
export function propertyFromRoute(pathname: string, search: { get(key: string): string | null }) {
  return (
    pathname.match(/^\/dashboard\/(?:brandforge|properties|siteforge\/versions)\/([a-f0-9-]{36})(?:\/|$)/i)?.[1] ??
    (pathname === '/dashboard/properties/new' ? search.get('resume') : null) ??
    search.get('propertyId')
  )
}

export function switchDestination(url: URL, id: string) {
  const path = url.pathname
  if (path.startsWith('/dashboard/siteforge/')) return '/dashboard/siteforge?propertyId=' + encodeURIComponent(id)
  if (path.startsWith('/dashboard/brandforge/')) return '/dashboard/brandforge/' + encodeURIComponent(id)
  if (path.startsWith('/dashboard/properties/')) return '/dashboard?propertyId=' + encodeURIComponent(id)
  if (path === '/dashboard/home' || path === '/dashboard/properties' || path === '/dashboard/portfolio')
    return null
  // Retain view choices, never another community’s record, campaign, request or account.
  const next = new URLSearchParams({ propertyId: id })
  for (const key of ['section', 'tab', 'start', 'end', 'range', 'period', 'fromPortfolio']) {
    const value = url.searchParams.get(key)
    if (value) next.set(key, value)
  }
  return path + '?' + next.toString()
}
