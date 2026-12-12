'use client'
import { useEffect, useEffectEvent, useState } from 'react'
import Link from 'next/link'
import { useAddProperty } from '../AddPropertyProvider'
import { usePropertyContext } from '@/components/layout/PropertyContext'
import { PropertyTemplatePicker } from '@/components/community/PropertyTemplatePicker'
import { createProperty, recoverPendingCreation, acknowledgeCreation } from '@/utils/property-setup/creation-client'
import { creationProfile, type CreationReceipt } from '@/utils/property-setup/creation-contracts'
import { propertyIdSchema, type SetupWorkspace } from '@/utils/property-setup/contracts'
import { formFromSnapshot } from '@/utils/property-setup/form'
import { CommunityFields } from '@/components/onboarding/SetupFields'
import { setupPanel, setupButton, setupPrimary } from '@/components/onboarding/IntakeFields'

export function CommunityStep() {
  const { refreshProperties } = usePropertyContext()
  const {
    setSetupHash, setSetupSnapshot, creationTemplate, setCreationTemplate, templatePending,
    setTemplatePending, setFormData, setStep, formData, updateCommunity, error, setError,
    goToNextStep, createdPropertyId, setCreatedPropertyId, isLoading, setIsLoading, restoreDraft,
  } = useAddProperty()
  const [recovered, setRecovered] = useState<CreationReceipt | null>(null)
  const [recoverOnEntry] = useState(!createdPropertyId)
  const [checking, setChecking] = useState(recoverOnEntry)
  const [failedResume, setFailedResume] = useState(false)

  async function accept(value: Pick<CreationReceipt, 'propertyId' | 'snapshot' | 'snapshotHash'>, resume: boolean, completed=false) {
    setCreatedPropertyId(value.propertyId)
    setSetupHash(value.snapshotHash)
    setSetupSnapshot(value.snapshot)
    setFormData({...formData, ...formFromSnapshot(value.snapshot)})
    setRecovered(null)
    setError(null)
    await refreshProperties(value.propertyId)
    if (completed) {
      acknowledgeCreation(value.propertyId)
      setStep('complete')
      return
    }
    if (resume && await restoreDraft(value.propertyId,value.snapshotHash)) return
    setStep(resume?'community':'contacts')
  }
  const resumeSaved=useEffectEvent((value:SetupWorkspace)=>accept(value,true,Boolean(value.property.onboarding_completed_at)))
  useEffect(()=>{
    if (!recoverOnEntry) return
    const controller = new AbortController()
    const id = new URLSearchParams(window.location.search).get('resume')
    async function recover() {
      if (!id) {
        const saved = await recoverPendingCreation()
        if (!controller.signal.aborted) setRecovered(saved)
        return
      }
      if (!propertyIdSchema.safeParse(id).success) throw new Error('This setup link is incomplete.')
      const response = await fetch(`/api/properties/${id}/setup`, {cache:'no-store',signal:controller.signal})
      const value:SetupWorkspace = await response.json()
      if (!response.ok || value.propertyId!==id || !value.snapshot || !value.snapshotHash || !value.canEdit)
        throw new Error('Unable to open this setup. Check that you have permission to manage this community.')
      if (!controller.signal.aborted) await resumeSaved(value)
    }
    void recover().catch(e=>{
      if (controller.signal.aborted) return
      setError(e instanceof Error?e.message:'Saved setup could not be checked.')
      setFailedResume(true)
    }).finally(()=>{if(!controller.signal.aborted)setChecking(false)})
    return ()=>controller.abort()
  },[recoverOnEntry,setError])
  async function submit(e:React.FormEvent){
    e.preventDefault()
    if(isLoading||checking||recovered)return
    if(createdPropertyId){goToNextStep();return}
    if(templatePending&&!creationTemplate){setError('Review and accept the selected template, or choose no template.');return}
    setIsLoading(true)
    setError(null)
    try {
      const result = await createProperty(creationProfile(formData.community),creationTemplate)
      await accept(result,false,Boolean(result.property.onboarding_completed_at))
    }catch(e){setError(e instanceof Error?e.message:'Creation is unconfirmed. Retry the same request.')}
    finally{setIsLoading(false)}
  }
  return <section className={setupPanel}>
    <h1 className="text-3xl font-semibold">{createdPropertyId?'Review community details':'Add community'}</h1>
    <p>{createdPropertyId?'Continuing saves your setup draft.':'Only the name is required to create a community. Return to Manage communities any time to resume setup.'}</p>
    {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
    {checking&&<p role="status">Checking saved setup…</p>}
    {failedResume&&<div className="flex gap-4"><button className={setupButton} onClick={()=>window.location.reload()}>Try again</button><Link className={setupButton} href="/dashboard/properties">Manage communities</Link></div>}
    {recovered&&!createdPropertyId&&<div className="space-y-3 rounded-xl border p-4">
      <p>Saved community · {recovered.property.name}</p>
      <button className={setupPrimary} onClick={()=>{setIsLoading(true);void accept(recovered,true,!!recovered.property.onboarding_completed_at).catch(e=>setError(e.message)).finally(()=>setIsLoading(false))}}>Resume saved community</button>
      <button className={setupButton} onClick={()=>{acknowledgeCreation(recovered.requestId);setRecovered(null)}}>Keep this community and start another</button>
    </div>}
    {!checking&&!failedResume&&!recovered&&<form className="space-y-6" onSubmit={submit}>
      <CommunityFields value={formData.community} onChange={updateCommunity}/>
      {!createdPropertyId&&<details><summary className="cursor-pointer font-medium">Copy details from another community (optional)</summary>
        <PropertyTemplatePicker onChange={(selection,pending)=>{setCreationTemplate(selection);setTemplatePending(pending)}}/>
      </details>}
      <button className={setupPrimary} disabled={isLoading||!formData.community.name.trim()}>{createdPropertyId?'Save draft and continue':'Create community and continue'}</button>
    </form>}
  </section>
}
