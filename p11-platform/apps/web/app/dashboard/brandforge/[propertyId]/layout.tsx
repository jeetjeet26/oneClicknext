import type { ReactNode } from 'react'
import { CreativeOwner } from '@/components/siteforge/CreativeOwner'

export default async function BrandScope({
  params,
  children,
}: {
  params: Promise<{ propertyId: string }>
  children: ReactNode
}) {
  const { propertyId } = await params
  return <CreativeOwner propertyId={propertyId}>{children}</CreativeOwner>
}
