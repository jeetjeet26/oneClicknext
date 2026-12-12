'use client'

import { notify } from '@/components/ui/AppDialogs'
import { brandRequest, brandResponse } from '@/utils/brandforge/client-requests'

import { use, useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { createBrowserClient } from '@supabase/ssr'
import { 
  ArrowLeft, Download, Sparkles, Palette, Type, 
  FileText, CheckCircle, Users,
  Target, Lightbulb, Camera, PenTool, Loader2, Wand2
} from 'lucide-react'
import { BrandForgeCompetitorCard } from '@/components/brandforge'
import type { ResearchAnalysis } from '@/utils/brandforge/research'

type BrandColor = { hex:string; name?:string; usage?:string }
type BrandFont = { name:string; usage?:string }
type BrandSection = {
  title?:string; tagline?:string; story?:string; brandEssence?:string; statement?:string
  differentiators?:string[]; competitiveAdvantage?:string; primary?:string | BrandColor[]
  demographics?:{age?:string; income?:string; lifestyle?:string}; psychographics?:string
  personas?:Array<{name:string; description?:string; needs?:string}>
  name?:string; meaning?:string; concept?:string; style?:string; variations?:string[]
  logoVariations?:string[]; logoUrl?:string; primary_url?:string; primaryFont?:BrandFont
  secondaryFont?:BrandFont; hierarchy?:string; palette?:string; secondary?:BrandColor[]
  patterns?:string; textures?:string; iconography?:string; photography?:string
  description?:string; mood?:string; examples?:string[]; reasoning?:string
  signage?:string; collateral?:string; digital?:string; environment?:string
  moodboardUrls?:string[]; generatedPhotos?:string[]; status?:string
  _meta?:{approval?:{status?:string}}
}
type BrandRecord = Partial<Record<typeof BRAND_SECTION_KEYS[number],BrandSection>> & {
  id:string; approval_status:string; generation_status:string; current_step:number; revision:number
  brand_book_pdf_url?:string; competitive_analysis?:Partial<ResearchAnalysis>
  conversation_summary?:{brandName:string;tagline?:string;targetAudience?:string}
  gemini_conversation_history?:Array<{role:string;content:string}>
}

// Component to render full section content
function SectionContent({ sectionKey, data }: { sectionKey: string; data: BrandSection }) {
  if (!data) return null

  switch (sectionKey) {
    case 'section_1_introduction':
      return (
        <div className="space-y-4">
          {data.title && <h4 className="text-xl font-bold text-slate-900">{data.title}</h4>}
          {data.tagline && <p className="text-lg text-indigo-600 font-medium">{data.tagline}</p>}
          {data.story && <p className="text-slate-700 leading-relaxed">{data.story}</p>}
          {data.brandEssence && (
            <div className="bg-indigo-50 rounded-lg p-4">
              <p className="text-sm text-indigo-600 font-medium">Brand essence</p>
              <p className="text-indigo-900">{data.brandEssence}</p>
            </div>
          )}
        </div>
      )

    case 'section_2_positioning':
      return (
        <div className="space-y-4">
          {data.statement && (
            <div className="bg-slate-50 rounded-lg p-4 border-l-4 border-indigo-600">
              <p className="text-lg font-medium text-slate-900">{data.statement}</p>
            </div>
          )}
          {data.differentiators && (
            <div>
              <p className="font-medium text-slate-700 mb-2">Key Differentiators:</p>
              <ul className="list-disc list-inside space-y-1 text-slate-600">
                {data.differentiators.map((d: string, i: number) => <li key={i}>{d}</li>)}
              </ul>
            </div>
          )}
          {data.competitiveAdvantage && (
            <p className="text-slate-700"><span className="font-medium">Competitive Advantage:</span> {data.competitiveAdvantage}</p>
          )}
        </div>
      )

    case 'section_3_target_audience':
      return (
        <div className="space-y-4">
          {typeof data.primary === 'string' && <p className="text-lg font-medium text-slate-900">{data.primary}</p>}
          {data.demographics && (
            <div className="grid grid-cols-3 gap-4">
              {data.demographics.age && (
                <div className="bg-slate-50 rounded-lg p-3 text-center">
                  <p className="text-sm text-slate-500">Age range</p>
                  <p className="font-semibold text-slate-900">{data.demographics.age}</p>
                </div>
              )}
              {data.demographics.income && (
                <div className="bg-slate-50 rounded-lg p-3 text-center">
                  <p className="text-sm text-slate-500">Income</p>
                  <p className="font-semibold text-slate-900">{data.demographics.income}</p>
                </div>
              )}
              {data.demographics.lifestyle && (
                <div className="bg-slate-50 rounded-lg p-3 text-center">
                  <p className="text-sm text-slate-500">Lifestyle</p>
                  <p className="font-semibold text-slate-900 text-sm">{data.demographics.lifestyle}</p>
                </div>
              )}
            </div>
          )}
          {data.psychographics && <p className="text-slate-700">{data.psychographics}</p>}
        </div>
      )

    case 'section_4_personas':
      return (
        <div className="space-y-4">
          {data.personas?.map((persona, i) => (
            <div key={i} className="bg-slate-50 rounded-lg p-4">
              <h5 className="font-semibold text-slate-900 mb-1">{persona.name}</h5>
              <p className="text-slate-600 text-sm mb-2">{persona.description}</p>
              {persona.needs && <p className="text-slate-700 text-sm"><span className="font-medium">Needs:</span> {persona.needs}</p>}
            </div>
          ))}
        </div>
      )

    case 'section_5_name_story':
      return (
        <div className="space-y-4">
          {data.name && <h4 className="text-2xl font-bold text-slate-900">{data.name}</h4>}
          {data.meaning && <p className="text-slate-700">{data.meaning}</p>}
          {data.story && (
            <div className="bg-amber-50 rounded-lg p-4 border-l-4 border-amber-400">
              <p className="text-amber-900 italic">{data.story}</p>
            </div>
          )}
        </div>
      )

    case 'section_6_logo':
      return (
        <div className="space-y-4">
          {data.concept && (
            <div>
              <p className="font-medium text-slate-700 mb-1">Concept:</p>
              <p className="text-slate-900">{data.concept}</p>
            </div>
          )}
          {data.style && <p className="text-slate-700"><span className="font-medium">Style:</span> {data.style}</p>}
          {data.variations && (
            <div>
              <p className="font-medium text-slate-700 mb-2">Logo Versions:</p>
              <div className="flex flex-wrap gap-2">
                {data.variations.map((v: string, i: number) => (
                  <span key={i} className="px-3 py-1 bg-slate-100 rounded-full text-sm text-slate-700">{v}</span>
                ))}
              </div>
            </div>
          )}
          
          {/* Show all generated logo variations */}
          {data.logoVariations && data.logoVariations.length > 0 ? (
            <div>
              <p className="font-medium text-slate-700 mb-2">Generated Logo Icons (click to view full size):</p>
              <p className="text-xs text-slate-500 mb-3">Icons only - add your brand name text using your typography</p>
              <div className="grid grid-cols-4 gap-4">
                {data.logoVariations.map((url: string, i: number) => (
                  <div 
                    key={i} 
                    className={`relative rounded-lg border-2 overflow-hidden cursor-pointer transition-all hover:scale-105 ${
                      url === data.logoUrl ? 'border-indigo-500 ring-2 ring-indigo-200' : 'border-slate-200'
                    }`}
                    onClick={() => window.open(url, '_blank')}
                  >
                    <img src={url} alt={`Logo variation ${i + 1}`} className="w-full aspect-square object-contain bg-white" />
                    {url === data.logoUrl && (
                      <div className="absolute top-1 right-1 bg-indigo-500 text-white text-xs px-2 py-0.5 rounded">
                        Primary
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : data.logoUrl ? (
            <div>
              <p className="font-medium text-slate-700 mb-2">Generated Logo Icon:</p>
              <img 
                src={data.logoUrl} 
                alt="Logo" 
                className="max-w-[200px] rounded-lg border bg-white p-4 cursor-pointer hover:scale-105 transition-transform" 
                onClick={() => window.open(data.logoUrl, '_blank')}
              />
            </div>
          ) : null}
        </div>
      )

    case 'section_7_typography':
      return (
        <div className="space-y-4">
          {data.primaryFont && (
            <div className="bg-slate-50 rounded-lg p-4">
              <p className="text-sm text-slate-500 mb-1">Primary font</p>
              <p className="text-2xl font-bold text-slate-900" style={{ fontFamily: data.primaryFont.name }}>{data.primaryFont.name}</p>
              <p className="text-slate-600 text-sm mt-1">{data.primaryFont.usage}</p>
            </div>
          )}
          {data.secondaryFont && (
            <div className="bg-slate-50 rounded-lg p-4">
              <p className="text-sm text-slate-500 mb-1">Secondary font</p>
              <p className="text-xl text-slate-900">{data.secondaryFont.name}</p>
              <p className="text-slate-600 text-sm mt-1">{data.secondaryFont.usage}</p>
            </div>
          )}
          {data.hierarchy && <p className="text-slate-700">{data.hierarchy}</p>}
        </div>
      )

    case 'section_8_colors':
      return (
        <div className="space-y-4">
          {data.palette && <p className="text-slate-700 mb-4">{data.palette}</p>}
          {Array.isArray(data.primary) && (
            <div>
              <p className="font-medium text-slate-700 mb-2">Primary Colors:</p>
              <div className="flex gap-4">
                {data.primary.map((c, i) => (
                  <div key={i} className="text-center">
                    <div 
                      className="w-16 h-16 rounded-lg shadow-md mb-2"
                      style={{ backgroundColor: c.hex }}
                    />
                    <p className="text-sm font-medium text-slate-900">{c.name}</p>
                    <p className="text-xs text-slate-500">{c.hex}</p>
                    {c.usage && <p className="text-xs text-slate-400 mt-1">{c.usage}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
          {Array.isArray(data.secondary) && (
            <div>
              <p className="font-medium text-slate-700 mb-2 mt-4">Secondary Colors:</p>
              <div className="flex gap-4">
                {data.secondary.map((c, i) => (
                  <div key={i} className="text-center">
                    <div 
                      className="w-12 h-12 rounded-lg shadow-md mb-2 border"
                      style={{ backgroundColor: c.hex }}
                    />
                    <p className="text-xs font-medium text-slate-900">{c.name}</p>
                    <p className="text-xs text-slate-500">{c.hex}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )

    case 'section_9_design_elements':
      return (
        <div className="space-y-4">
          {data.patterns && <p className="text-slate-700"><span className="font-medium">Patterns:</span> {data.patterns}</p>}
          {data.textures && <p className="text-slate-700"><span className="font-medium">Textures:</span> {data.textures}</p>}
          {data.iconography && <p className="text-slate-700"><span className="font-medium">Iconography:</span> {data.iconography}</p>}
          {data.photography && <p className="text-slate-700"><span className="font-medium">Photography Style:</span> {data.photography}</p>}
        </div>
      )

    case 'section_10_photo_yep':
      return (
        <div className="space-y-4">
          {data.description && <p className="text-slate-900 font-medium">{data.description}</p>}
          {data.mood && (
            <div className="bg-green-50 rounded-lg p-4">
              <p className="text-green-700"><span className="font-medium">Mood:</span> {data.mood}</p>
            </div>
          )}
          {data.examples && (
            <div>
              <p className="font-medium text-slate-700 mb-2">Examples of good photos:</p>
              <ul className="list-disc list-inside space-y-1 text-slate-600">
                {data.examples.map((ex: string, i: number) => <li key={i}>{ex}</li>)}
              </ul>
            </div>
          )}
        </div>
      )

    case 'section_11_photo_nope':
      return (
        <div className="space-y-4">
          {data.description && <p className="text-slate-900 font-medium">{data.description}</p>}
          {data.reasoning && (
            <div className="bg-red-50 rounded-lg p-4">
              <p className="text-red-700">{data.reasoning}</p>
            </div>
          )}
          {data.examples && (
            <div>
              <p className="font-medium text-slate-700 mb-2">Photos to avoid:</p>
              <ul className="list-disc list-inside space-y-1 text-red-600">
                {data.examples.map((ex: string, i: number) => <li key={i}>{ex}</li>)}
              </ul>
            </div>
          )}
        </div>
      )

    case 'section_12_implementation':
      return (
        <div className="space-y-4">
          {data.signage && <p className="text-slate-700"><span className="font-medium">Signage:</span> {data.signage}</p>}
          {data.collateral && <p className="text-slate-700"><span className="font-medium">Collateral:</span> {data.collateral}</p>}
          {data.digital && <p className="text-slate-700"><span className="font-medium">Digital:</span> {data.digital}</p>}
          {data.environment && <p className="text-slate-700"><span className="font-medium">Environment:</span> {data.environment}</p>}
        </div>
      )

    default:
      return (
        <pre className="text-sm text-slate-600 bg-slate-50 p-4 rounded-lg overflow-auto">
          {JSON.stringify(data, null, 2)}
        </pre>
      )
  }
}

const BRAND_SECTION_KEYS = [
  'section_1_introduction',
  'section_2_positioning',
  'section_3_target_audience',
  'section_4_personas',
  'section_5_name_story',
  'section_6_logo',
  'section_7_typography',
  'section_8_colors',
  'section_9_design_elements',
  'section_10_photo_yep',
  'section_11_photo_nope',
  'section_12_implementation',
] as const

function countApprovedSections(brandAsset: BrandRecord | null) {
  if (!brandAsset) return 0
  return BRAND_SECTION_KEYS.filter((key,index) => {
    const value=brandAsset?.[key]
    if(!value)return false
    if(brandAsset.approval_status==='approved')return true
    return index+1 < Number(brandAsset.current_step||1) && (value.status==='approved'||value._meta?.approval?.status==='approved')
  }).length
}

function getBrandStatusWarnings(brandAsset: BrandRecord | null) {
  const warnings: string[] = []
  const logoUrl = brandAsset?.section_6_logo?.primary_url || brandAsset?.section_6_logo?.logoUrl

  if (logoUrl === '/placeholder-logo.png') {
    warnings.push(
      'Logo generation fell back to a placeholder. You can keep using the brand book and regenerate visual assets later.'
    )
  }

  if (brandAsset?.generation_status === 'complete' && !brandAsset?.brand_book_pdf_url) {
    warnings.push(
      'All sections are approved, but the final downloadable export is not ready yet. Retry export from the completion flow if needed.'
    )
  }

  return warnings
}

export default function BrandBookViewerPage({ 
  params 
}: { 
  params: Promise<{ propertyId: string }> 
}) {
  const { propertyId } = use(params)
  const router = useRouter()
  const [loadError,setLoadError] = useState(false)
  const [brandAsset, setBrandAsset] = useState<BrandRecord|null>(null)
  const [property, setProperty] = useState<{name:string}|null>(null)
  const [loading, setLoading] = useState(true)
  const [expandedSection, setExpandedSection] = useState<string | null>(null)
  const [generatingImages, setGeneratingImages] = useState<string | null>(null) // 'logo' | 'moodboard' | 'photos'
  const [embeddingToKB, setEmbeddingToKB] = useState(false)
  const [embeddedToKB, setEmbeddedToKB] = useState(false)
  const fetchBrandAsset = useCallback(async () => {
    setLoadError(false)
    setLoading(true)
    try {
      const supabase = createBrowserClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
      )

      // Fetch brand asset
      const { data: brand, error: brandError } = await supabase
        .from('property_brand_assets')
        .select('*')
        .eq('property_id', propertyId)
        .single()

      if (brandError && brandError.code !== 'PGRST116') {
        throw brandError
      }

      // Fetch property info
      const { data: prop } = await supabase
        .from('properties')
        .select('id, name')
        .eq('id', propertyId)
        .single()

      setBrandAsset(brand)
      setProperty(prop)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [propertyId])

  useEffect(() => {
    const timer = setTimeout(() => void fetchBrandAsset(), 0)
    return () => clearTimeout(timer)
  }, [fetchBrandAsset])

  async function embedToKnowledgeBase() {
    if (!brandAsset) return
    setEmbeddingToKB(true)

    try {
      const res = await fetch('/api/brandforge/embed-to-kb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: brandRequest(imageRequestMemory, 'publish', { brandAssetId: brandAsset.id, propertyId, revision: brandAsset.revision })
      })

      const result = await brandResponse(res, imageRequestMemory, 'publish')
      setEmbeddedToKB(true)
      notify(`Brand knowledge published (${result.embeddedChunks} sections). Refresh the leasing assistant’s knowledge to use this version.`)
    } catch (err) {
      console.error('KB embedding failed:', err)
      notify(err instanceof Error ? err.message : 'Embedding failed')
    } finally {
      setEmbeddingToKB(false)
    }
  }

  const imageRequestMemory = useRef(new Map<string, { identity: string; requestId: string }>())

  async function generateImages(type: 'logo' | 'moodboard' | 'photo_examples') {
    if (!brandAsset) return
    setGeneratingImages(type)

    try {
      const res = await fetch('/api/brandforge/generate-images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: brandRequest(imageRequestMemory, 'visuals', { brandAssetId: brandAsset.id, propertyId, revision: brandAsset.revision, type })
      })

      await brandResponse(res, imageRequestMemory, 'visuals')

      // Generated visuals are a saved proposal and need review.
      router.push(`/dashboard/brandforge/${propertyId}/create`)
    } catch (err) {
      console.error('Image generation failed:', err)
      notify(err instanceof Error ? err.message : 'Image generation failed')
    } finally {
      setGeneratingImages(null)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600" />
      </div>
    )
  }

  if(loadError) return <p role="alert">Brand status unavailable. <button type="button" className="underline" onClick={()=>void fetchBrandAsset()}>Try again</button></p>
  const sections = brandAsset ? [
    { key: 'section_1_introduction', title: 'Introduction', icon: Sparkles },
    { key: 'section_2_positioning', title: 'Positioning', icon: Target },
    { key: 'section_3_target_audience', title: 'Target audience', icon: Users },
    { key: 'section_4_personas', title: 'Personas', icon: Users },
    { key: 'section_5_name_story', title: 'Brand name & story', icon: Lightbulb },
    { key: 'section_6_logo', title: 'Logo', icon: PenTool },
    { key: 'section_7_typography', title: 'Typography', icon: Type },
    { key: 'section_8_colors', title: 'Color palette', icon: Palette },
    { key: 'section_9_design_elements', title: 'Design elements', icon: PenTool },
    { key: 'section_10_photo_yep', title: 'Photo Guidelines (Yep)', icon: Camera },
    { key: 'section_11_photo_nope', title: 'Photo Guidelines (Nope)', icon: Camera },
    { key: 'section_12_implementation', title: 'Implementation', icon: FileText },
  ] as const : []

  const completedCount = countApprovedSections(brandAsset)
  const isComplete = brandAsset?.approval_status === 'approved'
  const statusWarnings = getBrandStatusWarnings(brandAsset)
  const research = brandAsset?.competitive_analysis as Partial<ResearchAnalysis> | undefined

  return (
    <div className="max-w-5xl mx-auto p-3 sm:p-8">
      {/* Header */}
      <div className="mb-8">
        <button
          onClick={() => router.back()}
          className="flex items-center gap-2 text-slate-600 hover:text-slate-900 mb-4"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
        
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold text-slate-900 mb-2">
              {brandAsset?.section_5_name_story?.name || property?.name || 'Brand Book'}
            </h1>
            <p className="text-slate-600">
              {brandAsset?.section_1_introduction?.tagline || 'Comprehensive brand guidelines'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {brandAsset && !isComplete && <Link className="console-action console-action-primary" href={`/dashboard/brandforge/${propertyId}/create`}>
              {['draft','conversation'].includes(brandAsset.generation_status)?'Continue brand strategy':'Continue section '+Math.min(12,brandAsset.current_step||1)+' of 12'}
            </Link>}
            <Link href={`/dashboard/brandforge/${propertyId}/assets`} className="rounded-lg border border-indigo-200 px-4 py-2 text-indigo-700">Review brand assets</Link>
            {brandAsset && <Link href={`/dashboard/brandforge/${propertyId}/import`} className="rounded-lg border border-indigo-200 px-4 py-2 text-indigo-700">Import replacement brand</Link>}
            {brandAsset && isComplete && (
              <button
                onClick={embedToKnowledgeBase}
                disabled={embeddingToKB || embeddedToKB}
                className={`px-4 py-2 rounded-lg flex items-center gap-2 ${
                  embeddedToKB 
                    ? 'bg-green-100 text-green-700 cursor-default'
                    : 'bg-amber-100 text-amber-700 hover:bg-amber-200'
                } disabled:opacity-50`}
              >
                {embeddingToKB ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Publishing…
                  </>
                ) : embeddedToKB ? (
                  <>
                    <CheckCircle className="w-4 h-4" />
                    Added to knowledge base
                  </>
                ) : (
                  <>
                    <FileText className="w-4 h-4" />
                    Add to knowledge base
                  </>
                )}
              </button>
            )}
            {brandAsset?.brand_book_pdf_url && (
              <a
                href={brandAsset.brand_book_pdf_url}
                download
                className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 flex items-center gap-2"
              >
                <Download className="w-4 h-4" />
                Download brand export
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Content */}
      {!brandAsset ? (
        <div className="bg-slate-50 rounded-xl border border-slate-200 p-12 text-center">
          <Sparkles className="w-16 h-16 text-slate-400 mx-auto mb-4" />
          <h3 className="text-xl font-semibold text-slate-900 mb-2">
            No brand book yet
          </h3>
          <p className="text-slate-600 mb-6">
            Generate a comprehensive brand book using BrandForge AI
          </p>
          <button
            onClick={() => router.push(`/dashboard/brandforge/${propertyId}/create`)}
            className="px-6 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700"
          >
            Generate brand book
          </button>
          <Link href={`/dashboard/brandforge/${propertyId}/import`} className="ml-3 inline-flex rounded-lg border border-indigo-300 px-5 py-3 text-indigo-700">Import existing brand</Link>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Progress indicator */}
          <div className="rounded-xl p-6 text-white bg-gradient-to-r from-indigo-600 to-purple-600">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-white/20 rounded-full flex items-center justify-center">
                  {isComplete ? <CheckCircle className="w-6 h-6" /> : <Sparkles className="w-5 h-5" />}
                </div>
                <div>
                  <h2 className="text-xl font-bold">
                    {isComplete ? 'Brand Book Complete!' : 'Brand Book Progress'}
                  </h2>
                  <p className="text-white/80 text-sm">
                    {isComplete 
                      ? 'Approved brand · '+completedCount+' sections'
                      : `${completedCount} of 12 sections complete`
                    }
                  </p>
                </div>
              </div>
              <div className="text-right">
                <span className="text-3xl font-bold">{completedCount}</span>
                <span className="text-xl text-white/70">/12</span>
              </div>
            </div>
            
            {/* Progress bar with color gradient based on completion */}
            <div className="w-full bg-black/30 rounded-full h-4 overflow-hidden">
              <div 
                className={`h-4 rounded-full transition-all duration-500 ${
                  completedCount === 0 ? 'bg-slate-400' :
                  completedCount <= 3 ? 'bg-gradient-to-r from-red-500 to-orange-500' :
                  completedCount <= 6 ? 'bg-gradient-to-r from-orange-500 to-yellow-500' :
                  completedCount <= 9 ? 'bg-gradient-to-r from-yellow-500 to-lime-500' :
                  completedCount < 12 ? 'bg-gradient-to-r from-lime-500 to-green-500' :
                  'bg-gradient-to-r from-green-500 to-emerald-500'
                }`}
                style={{ width: `${(completedCount / 12) * 100}%` }} 
              />
            </div>
            
            {/* Step markers */}
            <div className="flex justify-between mt-2 px-0.5">
              {Array.from({ length: 12 }, (_, i) => (
                <div
                  key={i}
                  className={`w-1.5 h-1.5 rounded-full transition-all ${
                    i < completedCount 
                      ? 'bg-white' 
                      : 'bg-white/30'
                  }`}
                />
              ))}
            </div>
          </div>

          {statusWarnings.length > 0 && (
            <div className="space-y-2">
              {statusWarnings.map((warning) => (
                <div
                  key={warning}
                  className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
                >
                  {warning}
                </div>
              ))}
            </div>
          )}

          {/* Brand Strategy Summary - Key info at a glance */}
          {brandAsset.conversation_summary && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-6">
              <h3 className="font-semibold text-amber-900 mb-3 flex items-center gap-2">
                <Lightbulb className="w-5 h-5" />
                Brand strategy summary
              </h3>
              <div className="grid md:grid-cols-3 gap-4 text-sm">
                <div>
                  <p className="text-amber-600 font-medium">Brand name</p>
                  <p className="text-amber-900">{brandAsset.conversation_summary.brandName}</p>
                </div>
                <div>
                  <p className="text-amber-600 font-medium">Tagline</p>
                  <p className="text-amber-900">{brandAsset.conversation_summary.tagline}</p>
                </div>
                <div>
                  <p className="text-amber-600 font-medium">Target audience</p>
                  <p className="text-amber-900">{brandAsset.conversation_summary.targetAudience}</p>
                </div>
              </div>
            </div>
          )}

          {research && <details className="workspace-disclosure">
            <summary>Competitor evidence used for this brand</summary>
            <div className="workspace-disclosure-body space-y-4">
              <p className="text-sm">
                {research.capturedAt ? 'Saved '+new Date(research.capturedAt).toLocaleDateString() : 'Research date unknown'}
                {research.evidence && <> · At capture, {research.evidence.current} current, {research.evidence.stale} older and {research.evidence.unverified} unverified.</>}
              </p>
              <Link href={`/dashboard/marketvision?propertyId=${propertyId}`} className="inline-block text-sm underline">Review current competitors in Market</Link>
              {research.warnings?.map((warning,i)=><p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" key={i}>{warning}</p>)}
              {research.marketGaps?.length ? <div>
                <h3 className="font-medium">Positioning hypotheses to check</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{research.marketGaps.map((item,i)=><li key={i}>{item}</li>)}</ul>
              </div> : null}
              {research.recommendations?.length ? <div>
                <h3 className="font-medium">Research recommendations</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{research.recommendations.map((item,i)=><li key={i}>{item}</li>)}</ul>
              </div> : null}
              {research.competitors?.length ? <div className="grid gap-5 md:grid-cols-2">
                {research.competitors.map((comp,i)=><BrandForgeCompetitorCard key={comp.id || i} competitor={{
                  ...comp, name:comp.name || 'Unnamed competitor', brandVoice:comp.brandVoice || 'Not analyzed',
                  evidenceStatus:comp.evidenceStatus || 'unverified', personality:comp.personality || 'Not analyzed',
                  positioning:comp.positioning || 'Not analyzed', targetAudience:comp.targetAudience || 'Not analyzed',
                  amenities:comp.amenities || [], photos:comp.photos || [], usps:comp.usps || [],
                  highlightedAmenities:comp.highlightedAmenities || [], activeSpecials:comp.activeSpecials || [],
                  lifestyleFocus:comp.lifestyleFocus || []
                }}/>)}
              </div> : <p className="text-sm">No individual competitor records were saved with this brand.</p>}
            </div>
          </details>}

          {/* Brand Strategy Conversation */}
          {brandAsset.gemini_conversation_history && brandAsset.gemini_conversation_history.length > 0 && (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <button
                onClick={() => setExpandedSection(expandedSection === 'conversation' ? null : 'conversation')}
                className="w-full p-4 flex items-center gap-3 hover:bg-slate-50 transition-colors"
              >
                <div className="p-2 rounded-lg bg-purple-100">
                  <Sparkles className="w-5 h-5 text-purple-600" />
                </div>
                <div className="flex-1 text-left">
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold text-slate-900">Brand strategy conversation</h3>
                    <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full">
                      {brandAsset.gemini_conversation_history.length} messages
                    </span>
                  </div>
                  <p className="text-sm text-slate-500">The AI-guided discovery that shaped this brand</p>
                </div>
                <svg 
                  className={`w-5 h-5 text-slate-400 transition-transform ${expandedSection === 'conversation' ? 'rotate-180' : ''}`}
                  fill="none" viewBox="0 0 24 24" stroke="currentColor"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {expandedSection === 'conversation' && (
                <div className="px-6 pb-6 border-t border-slate-100">
                  <div className="pt-4 space-y-3 max-h-96 overflow-y-auto">
                    {brandAsset.gemini_conversation_history.map((msg, i) => (
                      <div
                        key={i}
                        className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[80%] rounded-lg px-4 py-2 ${
                            msg.role === 'user'
                              ? 'bg-indigo-600 text-white'
                              : 'bg-slate-100 text-slate-900'
                          }`}
                        >
                          <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Section Cards - Expandable */}
          <div className="space-y-4">
            {sections.map(({ key, title, icon: Icon }) => {
              const sectionData = brandAsset[key]
              const hasData = sectionData && Object.keys(sectionData).length > 0
              const approved = hasData && (isComplete || sectionData.status==='approved' || sectionData._meta?.approval?.status==='approved')
              const isExpanded = expandedSection === key
              
              return (
                <div 
                  key={key}
                  className={`bg-white rounded-xl border overflow-hidden transition-all ${
                    hasData ? 'border-green-200' : 'border-slate-200'
                  }`}
                >
                  {/* Header - Clickable */}
                  <button
                    onClick={() => setExpandedSection(isExpanded ? null : key)}
                    className="w-full p-4 flex items-center gap-3 hover:bg-slate-50 transition-colors"
                  >
                    <div className={`p-2 rounded-lg ${approved ? 'bg-green-100' : 'bg-slate-100'}`}>
                      <Icon className={`w-5 h-5 ${approved ? 'text-green-600' : 'text-slate-400'}`} />
                    </div>
                    <div className="flex-1 text-left">
                      <div className="flex items-center gap-2">
                        <h3 className="font-semibold text-slate-900">{title}</h3>
                        {approved ? <CheckCircle aria-label="Approved" className="w-4 h-4 text-green-500" /> : hasData ? <span className="text-xs text-amber-800">Draft</span> : <span className="text-xs text-slate-500">No saved content</span>}
                      </div>
                    </div>
                    <svg 
                      className={`w-5 h-5 text-slate-400 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                      fill="none" viewBox="0 0 24 24" stroke="currentColor"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>

                  {/* Expanded Content */}
                  {isExpanded && hasData && (
                    <div className="px-6 pb-6 border-t border-slate-100">
                      <div className="pt-4">
                        <SectionContent sectionKey={key} data={sectionData} />
                        
                        {/* Generate Logo Button - always show for regeneration */}
                        {key === 'section_6_logo' && (
                          <button
                            onClick={() => generateImages('logo')}
                            disabled={generatingImages !== null}
                            className="mt-4 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-2"
                          >
                            {generatingImages === 'logo' ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                Generating 4 Logo Variations...
                              </>
                            ) : (
                              <>
                                <Wand2 className="w-4 h-4" />
                                {sectionData.logoUrl ? 'Regenerate Logo Icons' : 'Generate Logo with AI'}
                              </>
                            )}
                          </button>
                        )}
                        
                        {/* Generate Moodboard Button - always show for regeneration */}
                        {key === 'section_9_design_elements' && (
                          <button
                            onClick={() => generateImages('moodboard')}
                            disabled={generatingImages !== null}
                            className="mt-4 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-2"
                          >
                            {generatingImages === 'moodboard' ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                Generating Moodboard (4 images)...
                              </>
                            ) : (
                              <>
                                <Wand2 className="w-4 h-4" />
                                {sectionData.moodboardUrls ? 'Regenerate Moodboard' : 'Generate Moodboard with AI'}
                              </>
                            )}
                          </button>
                        )}
                        
                        {/* Display Moodboard Images */}
                        {key === 'section_9_design_elements' && sectionData.moodboardUrls && (
                          <div className="mt-4">
                            <p className="font-medium text-slate-700 mb-2">Generated Moodboard:</p>
                            <div className="grid grid-cols-3 gap-2">
                              {sectionData.moodboardUrls.map((url: string, i: number) => (
                                <img 
                                  key={i} 
                                  src={url} 
                                  alt={`Moodboard ${i + 1}`}
                                  className="rounded-lg border shadow-sm hover:scale-105 transition-transform cursor-pointer"
                                  onClick={() => window.open(url, '_blank')}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                        
                        {/* Generate Photo Examples Button - always show for regeneration */}
                        {key === 'section_10_photo_yep' && (
                          <button
                            onClick={() => generateImages('photo_examples')}
                            disabled={generatingImages !== null}
                            className="mt-4 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-2"
                          >
                            {generatingImages === 'photo_examples' ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                Generating Photo Examples...
                              </>
                            ) : (
                              <>
                                <Wand2 className="w-4 h-4" />
                                {sectionData.generatedPhotos ? 'Regenerate Photos' : 'Generate Photo Examples with AI'}
                              </>
                            )}
                          </button>
                        )}
                        
                        {/* Display Photo Examples */}
                        {key === 'section_10_photo_yep' && sectionData.generatedPhotos && (
                          <div className="mt-4">
                            <p className="font-medium text-slate-700 mb-2">AI-Generated Photo Examples:</p>
                            <div className="grid grid-cols-2 gap-3">
                              {sectionData.generatedPhotos.map((url: string, i: number) => (
                                <img 
                                  key={i} 
                                  src={url} 
                                  alt={`Photo example ${i + 1}`}
                                  className="rounded-lg border shadow-sm hover:scale-105 transition-transform cursor-pointer"
                                  onClick={() => window.open(url, '_blank')}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  
                  {isExpanded && !hasData && (
                    <div className="px-6 pb-6 border-t border-slate-100">
                      <p className="pt-4 text-slate-500 italic">This section has not been generated yet.</p>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

        </div>
      )}
    </div>
  )
}



