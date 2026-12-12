'use client'
import { WorkspaceDialog } from '@/components/ui/workspace-dialog'
import { DISCOVERY_COMPARISON_PREFIX } from '@/utils/marketvision/discovery-contracts'
import type { IdentityPreview } from '@/utils/marketvision/identity'
import { DecisionNote } from '@/components/ui/decision-note'

import { useState, useEffect } from 'react'
import { 
  Building2, 
  X, 
  Plus,
  Trash2,
  DollarSign,
  Loader2
} from 'lucide-react'
import { PROPERTY_TYPE_OPTIONS } from '@/utils/property-types'

interface UnitInput {
  unitType: string
  bedrooms: number
  bathrooms: number | null
  sqftMin: string
  sqftMax: string
  rentMin: string
  rentMax: string
  availableCount: string
}

interface CompetitorFormData {
  reason: string
  name: string
  address: string
  websiteUrl: string
  phone: string
  unitsCount: string
  yearBuilt: string
  propertyType: string
  amenities: string[]
  notes: string
  units: UnitInput[]
}

interface CompetitorFormProps {
  propertyId: string
  initialData?: Partial<CompetitorFormData> & { id?: string }
  onSubmit: (data: CompetitorFormData) => Promise<void>
  onClose: () => void
  isEdit?: boolean
  forSale?: boolean
  allowRent?: boolean
}

// Fallback amenities if API fails
const FALLBACK_AMENITIES = [
  'Pool', 'Fitness Center', 'Dog Park', 'Clubhouse', 'Business Center',
  'Package Lockers', 'EV Charging', 'Garage Parking', 'Covered Parking',
  'In-Unit Washer/Dryer', 'Balcony/Patio', 'Walk-In Closets', 'Stainless Appliances',
  'Granite Countertops', 'Hardwood Floors', 'Valet Trash', 'Gated Access',
  'Playground', 'Tennis Courts', 'Volleyball Court', 'Grilling Areas'
]

const UNIT_TYPES = ['Studio', '1BR', '2BR', '3BR', '4BR+']

export function CompetitorForm({ 
  propertyId, 
  initialData, 
  onSubmit, 
  onClose,
  isEdit = false,
  forSale = false,
  allowRent = !forSale
}: CompetitorFormProps) {
  const [formData, setFormData] = useState<CompetitorFormData>({
    reason: '',
    name: initialData?.name || '',
    address: initialData?.address || '',
    websiteUrl: initialData?.websiteUrl || '',
    phone: initialData?.phone || '',
    unitsCount: initialData?.unitsCount?.toString() || '',
    yearBuilt: initialData?.yearBuilt?.toString() || '',
    propertyType: initialData?.propertyType || '',
    amenities: initialData?.amenities || [],
    notes: initialData?.notes || '',
    units: initialData?.units || []
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showUnits, setShowUnits] = useState(formData.units.length > 0)

  const [preview, setPreview] = useState<IdentityPreview | null>(null)
  const [matches, setMatches] = useState<Array<{url:string; title:string}>>([])
  const [looking, setLooking] = useState(false)
  const [manual,setManual] = useState(isEdit)
  async function identify(url=formData.websiteUrl) {
    setError(null)
    setMatches([])
    setPreview(null)
    setLooking(true)
    try {
      const response = await fetch('/api/marketvision/identity',{
        method:'POST',headers:{'Content-Type':'application/json'},
        signal:AbortSignal.timeout(55000),
        body:JSON.stringify({propertyId,name:formData.name,address:formData.address,website:url.trim()})
      })
      const result=await response.json()
      if(!response.ok) throw new Error(result.error || 'Check the website or enter details manually.')
      if (result.matches) {
        setMatches(result.matches)
        if(!result.matches.length) setError('No matches found. Try a different name or paste the community website.')
        return
      }
      const item=result.preview as IdentityPreview
      setPreview(item)
      setFormData(old=>({...old, name:formData.name.trim() || item.name, websiteUrl:item.website, propertyType:item.propertyType || ''}))
      setManual(true)
    } catch(error) {setError(error instanceof Error ? error.message : 'Search unavailable. Enter the details manually.')}
    finally {setLooking(false)}
  }

  // Dynamic amenities from scraped data
  const [amenitiesOptions, setAmenitiesOptions] = useState<string[]>(FALLBACK_AMENITIES)
  const [loadingAmenities, setLoadingAmenities] = useState(true)
  const [scrapedAmenitiesCount, setScrapedAmenitiesCount] = useState(0)

  // Fetch amenities from API (aggregated from brand intelligence scrapes)
  useEffect(() => {
    const fetchAmenities = async () => {
      try {
        const res = await fetch(`/api/marketvision/amenities?propertyId=${propertyId}`)
        if (res.ok) {
          const data = await res.json()
          if (data.amenities && data.amenities.length > 0) {
            setAmenitiesOptions(data.amenities)
            setScrapedAmenitiesCount(data.scrapedCount || 0)
          }
        }
      } catch (err) {
        console.error('Failed to load amenities:', err)
        // Keep using fallback amenities
      } finally {
        setLoadingAmenities(false)
      }
    }

    fetchAmenities()
  }, [propertyId])

  const handleChange = (field: keyof CompetitorFormData, value: string | string[]) => {
    if (!isEdit && ['name','address','websiteUrl','propertyType'].includes(field)) {
      setPreview(null)
      setMatches([])
      if (field === 'websiteUrl' && preview) {
        setFormData(prev=>({...prev, name:'',propertyType:''}))
      }
    }
    setFormData(prev => ({ ...prev, [field]: value }))
  }

  const toggleAmenity = (amenity: string) => {
    const current = formData.amenities
    const updated = current.includes(amenity)
      ? current.filter(a => a !== amenity)
      : [...current, amenity]
    handleChange('amenities', updated)
  }

  const addUnit = () => {
    setFormData(prev => ({
      ...prev,
      units: [...prev.units, {
        unitType: '1BR',
        bedrooms: 1,
        bathrooms: null,
        sqftMin: '',
        sqftMax: '',
        rentMin: '',
        rentMax: '',
        availableCount: ''
      }]
    }))
    setShowUnits(true)
  }

  const removeUnit = (index: number) => {
    setFormData(prev => ({
      ...prev,
      units: prev.units.filter((_, i) => i !== index)
    }))
  }

  const updateUnit = (index: number, field: keyof UnitInput, value: string | number) => {
    setFormData(prev => ({
      ...prev,
      units: prev.units.map((unit, i) => 
        i === index ? { ...unit, [field]: value } : unit
      )
    }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()


    if (looking || loading) return
    if (!manual && !isEdit) return identify()
    if(!formData.propertyType) {
      setError('Choose the physical type. We could not confirm it from the listing.')
      return
    }
    if (!formData.name.trim()) {
      setError('Competitor name is required')
      return
    }

    setLoading(true)
    setError(null)

    try {
      const summary=preview?.quote ? DISCOVERY_COMPARISON_PREFIX+preview.basis+' Offering: '+preview.transaction.replaceAll('_',' ')+'. Source: '+preview.website+' · '+preview.quote.replace(/\s+/g,' ') : ''
      await onSubmit({...formData,notes:[summary,formData.notes].filter(Boolean).join('\n')})
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save competitor')
    } finally {
      setLoading(false)
    }
  }

  return (
    <WorkspaceDialog label={isEdit ? 'Edit competitor' : 'Add competitor'} onDismiss={()=>{if(!loading)onClose()}} className="m-auto w-[96vw] max-w-2xl rounded-xl">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
            <Building2 className="w-5 h-5 text-indigo-500" />
            {isEdit ? 'Edit Competitor' : 'Add Competitor'}
          </h2>
          <button
            aria-label="Close competitor form"
            disabled={loading} onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="overflow-y-auto max-h-[calc(90vh-140px)]">
          <fieldset disabled={loading||looking} className="min-w-0 p-6 space-y-6">
            {error && (
              <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-600 text-sm">
                {error}
              </div>
            )}

            {!isEdit && <p className="text-sm text-slate-600">Paste the community website or enter its name and city. Check the match before saving. A lookup reads public information without adding a competitor.</p>}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Website
                </label>
                <input
                  type="url"
                  aria-label="Website" value={formData.websiteUrl}
                  onChange={(e) => handleChange('websiteUrl', e.target.value)}
                  className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                  placeholder="https://..."
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Community name
                </label>
                <input
                  type="text"
                  aria-label="Property name" value={formData.name}
                  onChange={(e) => handleChange('name', e.target.value)}
                  className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                  placeholder="e.g., The Residences at Downtown"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  City or address
                </label>
                <input
                  type="text"
                  aria-label="Address" value={formData.address}
                  onChange={(e) => handleChange('address', e.target.value)}
                  className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                  placeholder="123 Main St, City, State 12345"
                />
              </div>

            </div>
            {!isEdit && <div className="space-y-3">
              {manual && <button type="button" onClick={()=>void identify()} className="rounded-lg border px-4 py-2 text-sm font-semibold">{looking?'Checking listing…':'Check listing again'}</button>}
              {!manual && <button type="button" className="ml-3 text-sm underline" onClick={()=>setManual(true)}>Enter manually</button>}
              {matches.length>0 && <div className="space-y-2"><p>Choose the community’s own page to check.</p>{matches.map(match=><button type="button" key={match.url} className="block w-full rounded-lg border p-3 text-left text-sm" onClick={()=>void identify(match.url)}>{match.title}<span className="block break-all text-xs">{match.url}</span></button>)}</div>}
              {preview && <div role="status" className="space-y-2 rounded-lg bg-indigo-50 p-4 text-sm"><strong>{preview.name} · {preview.transaction.replaceAll('_',' ')}</strong><p>{preview.basis}</p>{preview.quote&&<blockquote>“{preview.quote}”</blockquote>}<a className="underline" href={preview.website} target="_blank" rel="noreferrer">Check source page</a></div>}
            </div>}
            {manual && <>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Property type
                </label>
                <select aria-label="Property type"
                  value={formData.propertyType}
                  onChange={(e) => handleChange('propertyType', e.target.value)}
                  className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                >
                  <option value="">Choose a physical type</option>
                  {PROPERTY_TYPE_OPTIONS.map(type => (
                    <option key={type.value} value={type.value}>{type.label}</option>
                  ))}
                </select>
              </div>
            <details open={isEdit}><summary className="cursor-pointer py-3 font-medium">Additional details and corrections</summary>
            <div className="grid grid-cols-1 gap-4 py-3 md:grid-cols-2">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Phone
                </label>
                <input
                  type="tel"
                  aria-label="Phone" value={formData.phone}
                  onChange={(e) => handleChange('phone', e.target.value)}
                  className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                  placeholder="(555) 123-4567"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Total units
                </label>
                <input
                  type="number"
                  aria-label="Total units" value={formData.unitsCount}
                  onChange={(e) => handleChange('unitsCount', e.target.value)}
                  className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                  placeholder="e.g., 250"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Year built
                </label>
                <input
                  type="number"
                  aria-label="Year built" value={formData.yearBuilt}
                  onChange={(e) => handleChange('yearBuilt', e.target.value)}
                  className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                  placeholder="e.g., 2020"
                />
              </div>

            </div>

            {/* Amenities */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="block text-sm font-medium text-gray-700">
                  Amenities
                </label>
                {scrapedAmenitiesCount > 0 && (
                  <span className="text-xs text-indigo-600">
                    {scrapedAmenitiesCount} from competitor scrapes
                  </span>
                )}
              </div>
              {loadingAmenities ? (
                <div className="flex items-center gap-2 text-sm text-gray-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading amenities from scrapes...
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {amenitiesOptions.map((amenity, idx) => (
                    <button
                      key={amenity}
                      type="button"
                      onClick={() => toggleAmenity(amenity)}
                      className={`px-3 py-1.5 text-sm rounded-full border transition-colors ${
                        formData.amenities.includes(amenity)
                          ? 'bg-indigo-100 border-indigo-300 text-indigo-700'
                          : idx < scrapedAmenitiesCount
                            ? 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100'
                            : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
                      }`}
                    >
                      {amenity}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {forSale && <p className="rounded-lg bg-indigo-50 p-3 text-sm text-indigo-900">Home plans, homesite prices, HOA costs and incentives are collected with their sources in Competitive insights after the competitor is saved.</p>}
            {!isEdit && allowRent && (!preview || preview.transaction==='rental') && <>
            {/* Unit Pricing */}
            <div>
              <div className="flex items-center justify-between mb-3">
                <label className="block text-sm font-medium text-gray-700">
                  Unit pricing
                </label>
                <button
                  type="button"
                  onClick={addUnit}
                  className="flex items-center gap-1 text-sm text-indigo-600 hover:text-indigo-700"
                >
                  <Plus className="w-4 h-4" />
                  Add unit type
                </button>
              </div>

              {showUnits && formData.units.length > 0 && (
                <div className="space-y-3">
                  {formData.units.map((unit, index) => (
                    <div 
                      key={index}
                      className="bg-gray-50 rounded-lg p-4 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <select
                            value={unit.unitType}
                            onChange={(e) => {
                              updateUnit(index, 'unitType', e.target.value)
                              // Auto-set bedrooms based on type
                              const beds = e.target.value === 'Studio' ? 0 
                                : e.target.value === '4BR+' ? 4 
                                : parseInt(e.target.value)
                              updateUnit(index, 'bedrooms', beds)
                            }}
                            className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white"
                          >
                            {UNIT_TYPES.map(type => (
                              <option key={type} value={type}>{type}</option>
                            ))}
                          </select>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeUnit(index)}
                          className="p-1 text-gray-400 hover:text-red-500 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">
                            Rent min
                          </label>
                          <div className="relative">
                            <DollarSign className="absolute left-2 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                            <input
                              type="number"
                              aria-label={`Initial unit ${index+1} minimum price`} value={unit.rentMin}
                              onChange={(e) => updateUnit(index, 'rentMin', e.target.value)}
                              className="w-full pl-7 pr-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white"
                              placeholder="1200"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">
                            Rent max
                          </label>
                          <div className="relative">
                            <DollarSign className="absolute left-2 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                            <input
                              type="number"
                              aria-label={`Initial unit ${index+1} maximum price`} value={unit.rentMax}
                              onChange={(e) => updateUnit(index, 'rentMax', e.target.value)}
                              className="w-full pl-7 pr-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white"
                              placeholder="1500"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">
                            Sq ft min
                          </label>
                          <input
                            type="number"
                            value={unit.sqftMin}
                            onChange={(e) => updateUnit(index, 'sqftMin', e.target.value)}
                            className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white"
                            placeholder="650"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">
                            Available
                          </label>
                          <input
                            type="number"
                            value={unit.availableCount}
                            onChange={(e) => updateUnit(index, 'availableCount', e.target.value)}
                            className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white"
                            placeholder="5"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {!showUnits && (
                <button
                  type="button"
                  onClick={addUnit}
                  className="w-full p-4 border-2 border-dashed border-gray-200 rounded-lg text-gray-500 hover:text-indigo-600 hover:border-indigo-300 transition-colors text-sm"
                >
                  Click to add unit pricing information
                </button>
              )}
            </div>

            </>}
            <DecisionNote><label className="block text-sm">Note (optional)<textarea maxLength={2000} value={formData.reason} onChange={e=>handleChange('reason',e.target.value)} className="block w-full border rounded-lg p-2 mt-1" /></label></DecisionNote>
            <p className="text-xs text-gray-500">These are operator-reported details. Saving them does not verify them against a provider. Unknown prices and availability remain unknown.</p>
            {isEdit && <p className="text-sm text-gray-600">Edit individual saved units from the competitor details panel. This form changes property details only.</p>}
            {/* Notes */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Notes
              </label>
              <textarea
                aria-label="Notes" value={formData.notes}
                onChange={(e) => handleChange('notes', e.target.value)}
                rows={3}
                className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white resize-none"
                placeholder="Any additional notes about this competitor..."
              />
            </div>
            </details>
            </>}
          </fieldset>

          {/* Footer */}
          <div className="px-6 py-4 border-t border-gray-200 flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={loading} onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading||looking}
              className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors disabled:opacity-50"
            >
              {loading ? 'Saving...' : isEdit ? 'Save Changes' : looking ? 'Checking listing…' : manual ? 'Save competitor' : 'Check listing'}
            </button>
          </div>
        </form>
      </div>
    </WorkspaceDialog>
  )
}

