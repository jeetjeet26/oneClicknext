import { CommunityBrainWorkspace } from '@/components/community-brain/CommunityBrainWorkspace'
import { readReportScope } from '@/utils/analytics/reporting-period'

export default async function Page({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === 'string') params.set(key, value)
  }
  const propertyId = params.get('propertyId')
  const initialScope = params.get('source') === 'campaigns' && propertyId
    ? readReportScope(params, propertyId) : undefined
  return <CommunityBrainWorkspace portfolio initialScope={initialScope} key={JSON.stringify(initialScope)} />
}
