'use client'

import {DRAFT_FORMATS} from '@/utils/forgestudio/editor-state'
import {useUnsavedChanges} from '@/utils/use-unsaved-changes'
import {loadSocialConnections} from '@/utils/forgestudio/connections-client'

import {savedEditorialRequest} from '@/utils/forgestudio/client'
import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Calendar,
  Link2,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { AssetPickerModal } from './AssetPickerModal'

const CHANNELS = [
  { id: 'instagram', label: 'Instagram' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'linkedin', label: 'LinkedIn' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'x', label: 'X' },
] as const

type ChannelId = (typeof CHANNELS)[number]['id']
type ContentFormat = 'text' | 'image' | 'video' | 'reel' | 'carousel' | 'story'

const FORMATS: Array<{ id: ContentFormat; label: string }> = [
  { id: 'text', label: 'Text' },
  { id: 'image', label: 'Feed image' },
  { id: 'carousel', label: 'Carousel' },
  { id: 'story', label: 'Story' },
  { id: 'reel', label: 'Reel' },
  { id: 'video', label: 'Video' },
]

const DEFAULT_FORMATS: Record<ChannelId, ContentFormat[]> = {
  instagram: ['image'],
  facebook: ['text'],
  linkedin: ['text'],
  tiktok: ['video'],
  x: ['text'],
}

interface Connection {
  id: string
  platform: string
  account_name: string | null
  account_username: string | null
  is_active: boolean | null
}

interface SourceFact {
  text: string
  source?: string
}

type Offer = {id:string;unit_type:string;move_in_specials:string;expires_at:string|null;source_updated_at:string|null}
interface BriefBuilderProps {
  active?: boolean
  onConnections?: () => void
  initialAssetId?:string
  onRequestChanged:()=>void
  propertyId: string
  onGenerated: (result: { packageId: string; revisionId: string }) => void
}

/** Normalize legacy 'twitter' connections onto the 'x' channel. */
function channelForConnection(platform: string): ChannelId | null {
  const normalized = platform === 'twitter' ? 'x' : platform
  return CHANNELS.some((channel) => channel.id === normalized)
    ? (normalized as ChannelId)
    : null
}

export function BriefBuilder({ active=true, onConnections, propertyId, onGenerated, onRequestChanged, initialAssetId }: BriefBuilderProps) {
  const [title, setTitle] = useState('')
  const [objective, setObjective] = useState('')
  const [topic, setTopic] = useState('')
  const [audience, setAudience] = useState('')
  const [facts, setFacts] = useState<SourceFact[]>([])
  const [factDraft, setFactDraft] = useState('')
  const [mustAvoid, setMustAvoid] = useState('')
  const [selectedChannels, setSelectedChannels] = useState<ChannelId[]>([])
  const [offers,setOffers] = useState<Offer[]>([])
  const [offerStatus,setOfferStatus] = useState<'loading'|'ready'|'error'>('loading')
  const [offerId,setOfferId] = useState('')
  const selectedOffer = offers.find(o=>o.id===offerId)
  const [avoidClaims,setAvoidClaims] = useState<string[]>([])
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>(()=>initialAssetId?[initialAssetId]:[])
  const [formatSelections, setFormatSelections] = useState<Record<ChannelId, ContentFormat[]>>(
    () => structuredClone(DEFAULT_FORMATS)
  )
  const [showAssetPicker, setShowAssetPicker] = useState(false)

  const [connections, setConnections] = useState<Connection[]>([])
  const [loadingConnections, setLoadingConnections] = useState(true)
  const [connectionError,setConnectionError]=useState('')
  const [connectionReload,setConnectionReload]=useState(0)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [claimWarnings, setClaimWarnings] = useState<Array<{ type: string; text: string }>>([])

  useUnsavedChanges(Boolean(title || objective || topic || audience || facts.length || factDraft || mustAvoid || selectedChannels.length || offerId || avoidClaims.length || (initialAssetId ? selectedAssetIds.join() !== initialAssetId : selectedAssetIds.length)))
  useEffect(() => {
    if (!active) return
    const controller=new AbortController()
    queueMicrotask(()=>{
      if(controller.signal.aborted)return
      setLoadingConnections(true)
      setOfferStatus('loading')
    })
    void fetch('/api/forgestudio/offers?propertyId='+encodeURIComponent(propertyId),{signal:controller.signal,cache:'no-store'})
      .then(async r=>{const data=await r.json();if(!r.ok||!Array.isArray(data.offers))throw Error()
        if(!controller.signal.aborted){setOffers(data.offers);setOfferStatus('ready')}})
      .catch(()=>{if(!controller.signal.aborted){setOffers([]);setOfferStatus('error')}})
    loadSocialConnections(propertyId,controller.signal)
      .then(data=>{if(!controller.signal.aborted){setConnections((data.connections||[]).filter((connection:Connection)=>connection.is_active&&channelForConnection(connection.platform)));setConnectionError('')}})
      .catch(error=>{if(!controller.signal.aborted){setConnections([]);setConnectionError(error instanceof Error?error.message:'Connected accounts could not be loaded.')}})
      .finally(()=>{if(!controller.signal.aborted)setLoadingConnections(false)})
    return()=>controller.abort()
  },[propertyId,connectionReload,active])

  const formatPlan = selectedChannels.flatMap((platform) =>
    formatSelections[platform].map((contentFormat) => ({
      platform,
      contentFormat,
      quantity: 1,
    }))
  )

  const addFact = () => {
    const text = factDraft.trim()
    if (!text) return
    setFacts((prev) => [...prev, { text, source: 'operator' }])
    setFactDraft('')
  }

  const [now,setNow]=useState(()=>Date.now())
  useEffect(()=>{
    if(!selectedOffer?.expires_at || !active)return
    const timer=setInterval(()=>setNow(Date.now()),10000)
    return()=>clearInterval(timer)
  },[active,selectedOffer])
  const expired=Boolean(selectedOffer?.expires_at && Date.parse(selectedOffer.expires_at)<=now)
  const exclusions = [...mustAvoid.split(';').map(item=>item.trim()).filter(Boolean), ...avoidClaims]
  const briefProblem = facts.length + Number(!!factDraft.trim()) + Number(!!offerId) > 50
    ? 'Use up to 50 editorial notes including the selected offer.'
    : exclusions.length > 20 ? 'Keep up to 20 exclusions.'
    : exclusions.some(text=>text.length>300) ? 'Keep each exclusion under 301 characters.'
    : selectedChannels.some(id=>formatSelections[id].length===0) ? 'Select a format for each channel.' : ''
  const canGenerate = !briefProblem &&
    title.trim().length > 0 &&
    objective.trim().length > 0 &&
    selectedChannels.length > 0 &&
    selectedChannels.every(channel=>formatSelections[channel].length>0) &&
    (!offerId || (offerStatus==='ready' && !!selectedOffer && !expired)) &&
    formatPlan.length > 0 &&
    !generating

  const handleGenerate = async (requestedAt: number) => {
    if (!canGenerate) return
    if(selectedOffer?.expires_at && Date.parse(selectedOffer.expires_at)<=requestedAt) {
      setNow(requestedAt)
      return
    }
    setGenerating(true)
    setError(null)
    setClaimWarnings([])

    try {
      // 1. Create the brief.
      const request=await savedEditorialRequest('brief',{
          propertyId,
          title: title.trim(),
          objective: objective.trim(),
          topic: topic.trim() || null,
          audience: audience.trim() || null,
          sourceFacts: [...facts, ...(factDraft.trim()?[{text:factDraft.trim(),source:'operator'}]:[]),
            ...(selectedOffer?[{text:('Use the current approved inventory offer for '+selectedOffer.unit_type+' only if supported by structured inventory. '+selectedOffer.move_in_specials).slice(0,1000),source:'inventory_reference:'+selectedOffer.id}]:[])],
          constraints: {mustAvoid:exclusions},
          channels: selectedChannels,
          connectionIds: [],
          assetIds: selectedAssetIds,
          formatPlan,
        })
      const briefRes = await fetch('/api/forgestudio/briefs', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request.body)})
      const briefData = await briefRes.json()
      if (!briefRes.ok) {
        throw new Error(briefData.error || 'Failed to create brief')
      }

      // Keep this generation identity across a lost response or page reload.
      const generationRequest=await savedEditorialRequest('generate-'+briefData.brief.id,{briefId:briefData.brief.id})
      const generateRes = await fetch(`/api/forgestudio/briefs/${briefData.brief.id}/generate`, {
        method: 'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(generationRequest.body),
      })
      const generateData = await generateRes.json()
      if (!generateRes.ok || generateRes.status===202) {
        if (generateRes.status === 422 && generateData.unsupportedClaims) {
          setClaimWarnings(generateData.unsupportedClaims)
          throw new Error(
            'The draft included claims without approved evidence. Review the source or exclude each claim and try again.'
          )
        }
        throw new Error(generateData.error || 'Generation failed')
      }

      request.acknowledge();generationRequest.acknowledge()
      setTitle(''); setObjective(''); setTopic(''); setAudience(''); setFacts([]); setFactDraft('')
      setMustAvoid(''); setAvoidClaims([]); setSelectedChannels([]); setSelectedAssetIds([]); setOfferId('')
      setFormatSelections(structuredClone(DEFAULT_FORMATS))
      onGenerated({
        packageId: generateData.result.packageId,
        revisionId: generateData.result.revisionId,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setGenerating(false);onRequestChanged()
    }
  }

  return (
    <fieldset disabled={generating} className="min-w-0 bg-white rounded-xl border border-slate-200 p-4 sm:p-6 space-y-6">
      <div>
        <h3 className="text-lg font-semibold text-slate-900">New campaign brief</h3>
        <p className="text-sm text-slate-500">
          Pick channels for draft copy. Choose authorized accounts and a time after you approve the exact revision. Your draft stays here while you switch Content tabs.
        </p>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Draft channels *</legend>
        <div className="flex flex-wrap gap-2">{CHANNELS.map(channel=><button key={channel.id} type="button" aria-pressed={selectedChannels.includes(channel.id)} className="console-action aria-pressed:bg-slate-900 aria-pressed:text-white" onClick={()=>setSelectedChannels(prev=>prev.includes(channel.id)?prev.filter(id=>id!==channel.id):[...prev,channel.id])}>{channel.label}</button>)}</div>
        {loadingConnections ? <p role="status" className="text-sm">Checking account connections…</p> :
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
            {connectionError ? <span role="alert">{connectionError} <button type="button" className="underline" onClick={()=>setConnectionReload(v=>v+1)}>Check again</button></span> :
              <span>{connections.length ? 'Connected accounts · '+connections.map(c=>c.account_username||c.account_name||c.platform).join(', ') : 'No connected accounts. You can draft now and connect before scheduling.'}</span>}
            {onConnections && <button type="button" className="inline-flex items-center gap-1 underline" onClick={onConnections}><Link2 size={15}/>Connections</button>}
          </div>}
      </fieldset>
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
          <div>
            <p>{error}</p>
            {claimWarnings.length > 0 && (
              <ul className="mt-2 list-disc list-inside">
                {claimWarnings.map((claim, index) => (
                  <li key={index}>
                    <span className="font-medium">{claim.type}</span> · {claim.text}
                    <button type="button" className="ml-3 underline" onClick={()=>{setAvoidClaims(prev=>[...prev,claim.text.slice(0,300)]);setClaimWarnings(prev=>prev.filter(c=>c!==claim))}}>Exclude claim from next draft</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            Campaign title *
          </label>
          <input
            aria-label="Campaign title"
            maxLength={300} value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="August pool season push"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            Topic / theme
          </label>
          <input
            aria-label="Topic or theme" maxLength={2000} value={topic}
            onChange={(event) => setTopic(event.target.value)}
            placeholder="Resort-style pool at golden hour"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
          />
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium text-slate-700 mb-1">
          Objective *
        </label>
        <textarea
          aria-label="Campaign objective"
          maxLength={2000} value={objective}
          onChange={(event) => setObjective(event.target.value)}
            placeholder="Drive tour bookings from renters seeking pet-friendly homes this fall"
          rows={2}
          className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            Audience
          </label>
          <input
            aria-label="Audience" maxLength={2000} value={audience}
            onChange={(event) => setAudience(event.target.value)}
            placeholder="Pet owners seeking flexible work-from-home space"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            Avoid (separate with ;)
          </label>
          <input
            aria-label="Avoid" maxLength={2000} value={mustAvoid}
            onChange={(event) => setMustAvoid(event.target.value)}
            placeholder="specific rent amounts; competitor names"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
          />
        </div>
      </div>

      {/* Source facts */}
      <div>
        <label className="block text-sm font-medium text-slate-700 mb-1">
          Editorial notes
        </label>
        <p className="text-xs text-slate-500 mb-2">
          Use this for editorial guidance. Sensitive facts such as pricing, specials, availability,
          or testimonials require an approved structured source before they can become claims.
        </p>
        <div className="flex gap-2">
          <input
            value={factDraft}
            onChange={(event) => setFactDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                addFact()
              }
            }}
            aria-label="Editorial note" maxLength={1000} placeholder="Focus on the courtyard and natural light"
            className="min-w-0 flex-1 px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
          />
          <button
            aria-label="Add editorial note" onClick={addFact}
            className="px-3 py-2 bg-slate-100 rounded-lg text-slate-700 hover:bg-slate-200"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
        {facts.length > 0 && (
          <ul className="mt-2 space-y-1">
            {facts.map((fact, index) => (
              <li
                key={index}
                className="flex items-center justify-between text-sm bg-slate-50 rounded-lg px-3 py-1.5 text-slate-700"
              >
                <span>{fact.text}</span>
                <button
                  aria-label={`Remove editorial note ${index+1}`} onClick={() => setFacts((prev) => prev.filter((_, i) => i !== index))}
                  className="text-slate-400 hover:text-red-500"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-2 text-sm">
        <h4 className="font-medium">Approved move-in offer (optional)</h4>
        {offerStatus==='loading'? <p role="status">Checking approved inventory…</p> : offerStatus==='error'?
          <p>Offers unavailable. <button type="button" className="underline" onClick={()=>setConnectionReload(v=>v+1)}>Check again</button></p> :
          offers.length>0?<select className="block w-full rounded-lg border p-2" aria-label="Approved offer" value={offerId} onChange={e=>setOfferId(e.target.value)}>
            <option value="">No offer</option>
            {offers.map(offer=><option value={offer.id} key={offer.id}>{offer.unit_type} · {offer.move_in_specials}</option>)}
          </select>:<p>No current offers in the latest approved inventory.</p>}
        {selectedOffer && <p className="break-words">Approved inventory · {selectedOffer.unit_type} · {selectedOffer.move_in_specials} · {selectedOffer.expires_at?'Expires '+new Date(selectedOffer.expires_at).toLocaleString():'No expiry provided'}</p>}
        {offerId && (expired || (!selectedOffer && offerStatus==='ready')) && <p role="alert">This offer is no longer active. Remove it or select a current offer.</p>}
        {offerId && <button type="button" className="mr-3 underline" onClick={()=>setOfferId('')}>Remove offer</button>}
        <a href={'/dashboard/community?section=floorplans&propertyId='+propertyId+(offerId?'&unitReview='+offerId:'')} target="_blank" rel="noopener noreferrer" className="underline">Review offer source in Floor plans ↗</a>
        <a href={'/dashboard/community?section=facts&propertyId='+propertyId} target="_blank" rel="noopener noreferrer" className="ml-3 underline">Review community facts ↗</a>
        {avoidClaims.map((claim,index)=><p key={index}>Excluded · {claim} <button className="underline" type="button" onClick={()=>setAvoidClaims(items=>items.filter((_,i)=>i!==index))}>Remove exclusion</button></p>)}
      </div>
      {/* Coordinated format plan */}
      {selectedChannels.length > 0 && (
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            Channel format plan *
          </label>
          <p className="text-xs text-slate-500 mb-3">
            Choose one or more publishing formats per channel. Each selected format creates one draft to review.
          </p>
          <div className="space-y-3">
            {selectedChannels.map((channel) => (
              <div
                key={channel}
                className="rounded-lg border border-slate-200 p-3"
              >
                <p className="text-sm font-medium capitalize text-slate-800 mb-2">
                  {channel}
                </p>
                {(['recommended','other'] as const).map(group=>{
                  const buttons=FORMATS.filter(format=>
                    DRAFT_FORMATS[channel].some(id=>id===format.id)===(group==='recommended')
                  ).map(format=>{
                    const selected=formatSelections[channel].includes(format.id)
                    return <button type="button" key={format.id} aria-pressed={selected}
                      className={`rounded-full border px-3 py-2 text-sm ${selected?'bg-violet-600 text-white border-violet-600':'border-slate-300 text-slate-600'}`}
                      onClick={()=>setFormatSelections(current=>({
                        ...current,[channel]:selected?current[channel].filter(value=>value!==format.id):[...current[channel],format.id],
                      }))}>
                      {format.label}
                    </button>
                  })
                  if(group==='recommended')return <div key={group} className="flex flex-wrap gap-2">{buttons}</div>
                  const extraCount=formatSelections[channel].filter(format=>!DRAFT_FORMATS[channel].some(id=>id===format)).length
                  return <details key={group} className="mt-3 text-sm">
                    <summary className="cursor-pointer text-slate-600">Other draft formats{extraCount>0 && ' · '+extraCount+' selected'}</summary>
                    <p className="my-2 text-slate-600">Use these for planning. You may need to change the format or attach media before publishing from the console.</p>
                    <div className="flex flex-wrap gap-2">{buttons}</div>
                  </details>
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Assets */}
      <div>
        <label className="block text-sm font-medium text-slate-700 mb-1">
          Community assets
        </label>
        <div className="flex items-center gap-2">
          <button
            disabled={selectedAssetIds.length>=20} onClick={() => setShowAssetPicker(true)}
            className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50"
          >
            Select photos / videos
          </button>
          {selectedAssetIds.length > 0 && (
            <span className="text-sm text-slate-500 flex items-center gap-1">
              {selectedAssetIds.length} of 20 selected
              <button
                aria-label="Clear selected media" onClick={() => setSelectedAssetIds([])}
                className="text-slate-400 hover:text-red-500"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          )}
        </div>
        <p className="text-xs text-slate-500 mt-1">
          Instagram and TikTok require media — select at least one image or video for those
          channels.
        </p>
      </div>

      {briefProblem&&<p role="alert" className="text-sm text-amber-900">{briefProblem}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
        <p className="text-sm text-slate-600">{formatPlan.length} {formatPlan.length===1?'draft':'drafts'} · No posts will be scheduled</p>
        <button
          onClick={() => void handleGenerate(Date.now())}
          disabled={!canGenerate}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-lg font-medium text-sm transition-all ${
            canGenerate
              ? 'bg-gradient-to-r from-violet-600 to-fuchsia-600 text-white hover:opacity-90'
              : 'bg-slate-100 text-slate-400 cursor-not-allowed'
          }`}
        >
          {generating ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" /> Generating channel drafts…
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4" /> Generate for review
            </>
          )}
        </button>
      </div>

      {showAssetPicker && (
        <AssetPickerModal
          propertyId={propertyId}
          title="Add community asset"
          onClose={() => setShowAssetPicker(false)}
          onSelect={(asset) => {
            setSelectedAssetIds((prev) =>
              prev.includes(asset.id) ? prev : [...prev, asset.id]
            )
            setShowAssetPicker(false)
          }}
        />
      )}

      <p className="text-xs text-slate-400 flex items-center gap-1">
        <Calendar className="w-3 h-3" />
        Scheduling happens after you approve the generated revision in the review studio.
      </p>
    </fieldset>
  )
}
