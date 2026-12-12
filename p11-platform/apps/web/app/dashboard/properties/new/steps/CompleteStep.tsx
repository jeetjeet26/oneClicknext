'use client'
import Link from 'next/link'
import {useAddProperty} from '../AddPropertyProvider'
import {setupDestination} from '@/utils/property-setup/intake'
import {setupPanel,setupPrimary} from '@/components/onboarding/IntakeFields'
import {propertyWorkflow} from '@/components/onboarding/SetupHandoff'

export function CompleteStep(){
  const {formData,createdPropertyId}=useAddProperty()
  return <section className={setupPanel}>
    <h1 className="text-3xl font-semibold">Setup plan saved</h1>
    <p>{formData.community.name} setup is saved.</p>
    <p>{formData.contacts.length} internal contacts · {formData.integrations.length} connection plans · {formData.community.intake?.sources.length||0} source references</p>
    <p>Standard products are available. Source review, provider verification and launch approval each have their own status.</p>
    {createdPropertyId&&<div className="flex flex-wrap items-center gap-4">
      <Link className={setupPrimary} href={setupDestination(createdPropertyId)+'&openNext=1'}>Open next setup task</Link>
      {formData.community.websiteUrl&&<Link className="underline" href={propertyWorkflow('/dashboard/community?section=knowledge&captureFrom=website',createdPropertyId)}>Review saved website before reading</Link>}
    </div>}
  </section>
}
