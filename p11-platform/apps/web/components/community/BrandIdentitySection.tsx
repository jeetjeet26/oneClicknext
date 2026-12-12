'use client'

import { Sparkles, Eye, Download, Palette, FileText } from 'lucide-react'
import { useEffect, useState } from 'react'

import Link from 'next/link'
import { PropertyBrandInsightsCard } from '@/components/brandforge/PropertyBrandInsightsCard'

interface BrandStatus {
  revision: number
  approvedSections: number
  isComplete: boolean
  generationStatus: string
  currentStep?: number
  brandName?: string
  progress: number
  statusMessage?: string
  nextRecommendedAction?: string
  pdfUrl?: string
  colors?: {primary?:{hex:string};secondary?:{hex:string};accents?:{hex:string}[]}
}

interface BrandIdentitySectionProps {
  propertyId: string
  propertyName: string
}

export function BrandIdentitySection({ propertyId, propertyName }: BrandIdentitySectionProps) {
  const [error, setError] = useState(false)
  const [brandAsset, setBrandAsset] = useState<BrandStatus|null>(null)
  const [hasDocuments, setHasDocuments] = useState(false)
  const [loading, setLoading] = useState(true)

  const [refresh,setRefresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      setLoading(true)
      setError(false)
      try {
        const response = await fetch('/api/brandforge/status?propertyId='+propertyId, {signal:controller.signal, cache:'no-store'})
        if(!response.ok) throw Error()
        const data=await response.json()
        if(controller.signal.aborted)return
        setBrandAsset(data.brandAsset ?? null)
        setHasDocuments(false)
        if(!data.exists){
          const docs=await fetch('/api/documents?propertyId='+propertyId, {signal:controller.signal})
          if(docs.ok) {
            const value=await docs.json()
            if(!controller.signal.aborted)setHasDocuments(Boolean(value.documents?.length))
          }
        }
      } catch {
        if(!controller.signal.aborted)setError(true)
      } finally {
        if(!controller.signal.aborted)setLoading(false)
      }
    }
    void load()
    return ()=>controller.abort()
  }, [propertyId,refresh])

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 animate-pulse">
        <div className="h-6 bg-gray-200 rounded w-1/3 mb-4"></div>
        <div className="h-20 bg-gray-100 rounded"></div>
      </div>
    )
  }

  if (error) return <section role="alert" className="console-panel p-5">Brand status unavailable. <button type="button" className="underline" onClick={()=>setRefresh(n=>n+1)}>Retry</button></section>
  // If formal brand book exists, show that
  if (brandAsset) {
    return <FormalBrandBookCard brandAsset={brandAsset} propertyId={propertyId} />
  }

  return <section className="space-y-4">
    <div className="console-panel p-5">
      <h2 className="text-lg font-semibold">Brand</h2>
      <p className="mt-1 text-sm text-slate-600">Use a website or brand package, or create a brand for {propertyName}.</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Link className="console-action console-action-primary" href={`/dashboard/brandforge/${propertyId}/import`}>Import existing brand</Link>
        <Link className="console-action" href={`/dashboard/brandforge/${propertyId}/create`}>Create brand book</Link>
        <Link className="console-action" href={`/dashboard/brandforge/${propertyId}/assets`}>Review brand assets</Link>
      </div>
    </div>
    {hasDocuments && <PropertyBrandInsightsCard propertyId={propertyId} propertyName={propertyName} />}
  </section>
}

// Formal brand book card (when generated via BrandForge)
function FormalBrandBookCard({ brandAsset, propertyId }: {brandAsset:BrandStatus;propertyId:string}) {

  const colors = [
    brandAsset.colors?.primary?.hex,
    brandAsset.colors?.secondary?.hex,
    ...(brandAsset.colors?.accents?.map(a => a.hex) || [])
  ].filter(Boolean)

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-600" />
            Brand book
          </h3>
          <p className="text-sm text-gray-500 mt-1">
            BrandForge · revision {brandAsset.revision}
          </p>
        </div>
      </div>

      {/* Color Palette */}
      {colors.length > 0 && (
        <div className="flex gap-2 mb-4">
          {colors.slice(0, 5).map((color, idx) => (
            <div
              key={idx}
              className="w-12 h-12 rounded-lg border-2 border-white shadow-sm"
              style={{ backgroundColor: color }}
              title={color}
            />
          ))}
        </div>
      )}

      {/* Brand Stats Grid */}
      <div className="grid gap-3 sm:grid-cols-3 mb-4">
        <div className="bg-gray-50 rounded-lg p-3 text-center">
          <Palette className="w-4 h-4 text-indigo-600 mx-auto mb-1" />
          <p className="text-xs font-medium text-gray-500">Brand name</p>
          <p className="text-sm font-semibold text-gray-900">
            {brandAsset.brandName || 'Generated'}
          </p>
        </div>
        <div className="bg-gray-50 rounded-lg p-3 text-center">
          <FileText className="w-4 h-4 text-indigo-600 mx-auto mb-1" />
          <p className="text-xs font-medium text-gray-500">Progress</p>
          <p className="text-sm font-semibold text-gray-900">
            {brandAsset.progress}%
          </p>
        </div>
        <div className="bg-gray-50 rounded-lg p-3 text-center">
          <Sparkles className="w-4 h-4 text-indigo-600 mx-auto mb-1" />
          <p className="text-xs font-medium text-gray-500">Sections</p>
          <p className="text-sm font-semibold text-gray-900">
            {brandAsset.approvedSections}/12
          </p>
        </div>
      </div>

      {brandAsset.statusMessage && (
        <p className="mb-4 text-sm text-gray-500">{brandAsset.statusMessage}</p>
      )}
      {brandAsset.nextRecommendedAction && (
        <p className="mb-4 text-xs text-gray-500">{brandAsset.nextRecommendedAction}</p>
      )}

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-gray-100">
        <div className="text-xs text-gray-500">
          {brandAsset.isComplete ? 'Complete' : 'In Progress'}
        </div>
        
        <div className="flex flex-wrap gap-3">
          {!brandAsset.isComplete && <Link className="console-action console-action-primary" href={`/dashboard/brandforge/${propertyId}/create`}>
            {['draft','conversation'].includes(brandAsset.generationStatus)?'Continue brand strategy':'Continue section '+Math.min(12,brandAsset.currentStep || 1)+' of 12'}
          </Link>}
          <Link
            href={`/dashboard/brandforge/${propertyId}`}
            className="text-sm text-indigo-600 hover:text-indigo-700 font-medium flex items-center gap-1"
          >
            <Eye className="w-3.5 h-3.5" />
            View details
          </Link>
          {brandAsset.pdfUrl && (
            <a
              href={brandAsset.pdfUrl}
              download
              className="text-sm text-indigo-600 hover:text-indigo-700 font-medium flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              Export
            </a>
          )}
        </div>
      </div>
    </div>
  )
}


