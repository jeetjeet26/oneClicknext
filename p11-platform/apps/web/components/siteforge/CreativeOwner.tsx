'use client'

import { useEffect, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { usePropertyContext } from '@/components/layout/PropertyContext'

export function CreativeOwner({
  propertyId,
  children,
  resolveWebsite = false,
}: {
  propertyId: string
  children: ReactNode
  resolveWebsite?: boolean
}) {
  const { currentProperty, properties, isSwitchingProperty, setProperty } = usePropertyContext()
  const query = useSearchParams()
  const allowed = properties.some((p) => p.id === propertyId)
  const adopt = resolveWebsite && allowed && !isSwitchingProperty && !query.get('propertyId')
  useEffect(() => {
    if (adopt && currentProperty.id !== propertyId) setProperty(propertyId, { fromRecord: true })
  }, [adopt, currentProperty.id, propertyId, setProperty])
  if (isSwitchingProperty || (adopt && currentProperty.id !== propertyId))
    return <p role="status">Opening the community for this record…</p>
  if (!allowed || currentProperty.id !== propertyId)
    return (
      <p role="alert">
        This record is unavailable in the selected community. Choose the community that owns it.
      </p>
    )
  return <>{children}</>
}
