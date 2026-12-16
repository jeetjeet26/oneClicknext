'use client'

import Link from 'next/link'
import { useState } from 'react'
import { PublicationResults } from '@/components/forgestudio/PublicationResults'
import { useSearchParams } from 'next/navigation'
import { usePropertyContext } from '@/components/layout/PropertyContext'
import {
  AssetGallery,
  ForgeStudioConfig,
  SocialConnections,
  CampaignWorkspace,
  PublicationCalendar,
} from '@/components/forgestudio'
import { Sparkles, Image as ImageIcon, Calendar, Settings, ShieldCheck, Link2, Megaphone } from 'lucide-react'

type TabId = 'campaigns' | 'assets' | 'schedule' | 'results' | 'connections' | 'settings'

const TAB_IDS: TabId[] = ['campaigns', 'assets', 'schedule', 'results', 'connections', 'settings']

export default function ForgeStudioPage() {
  const { currentProperty } = usePropertyContext()
  const searchParams = useSearchParams()
  const routeKey = searchParams.toString()
  const candidateAsset = searchParams.get('assetId') || ''
  const initialAssetId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
    candidateAsset,
  )
    ? candidateAsset
    : undefined
  const candidateBrief = searchParams.get('briefId') || ''
  const initialBriefId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
    candidateBrief,
  )
    ? candidateBrief
    : undefined
  const requestedTab = searchParams.get('tab')
  const routeTab = TAB_IDS.includes(requestedTab as TabId) ? (requestedTab as TabId) : 'campaigns'
  const [scheduleDraft, setScheduleDraft] = useState(false)
  const [selectedTab, setSelectedTab] = useState<{ route: string; tab: TabId } | null>(null)
  const activeTab = selectedTab?.route === routeKey ? selectedTab.tab : routeTab
  const setActiveTab = (tab: TabId) => setSelectedTab({ route: routeKey, tab })

  const tabs = [
    { id: 'campaigns' as TabId, label: 'Campaigns', icon: Megaphone },
    { id: 'assets' as TabId, label: 'Assets', icon: ImageIcon },
    { id: 'schedule' as TabId, label: 'Schedule', icon: Calendar },
    { id: 'results' as TabId, label: 'Results', icon: ShieldCheck },
    { id: 'connections' as TabId, label: 'Connections', icon: Link2 },
    { id: 'settings' as TabId, label: 'Settings', icon: Settings },
  ]

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <div className="h-14 w-14 rounded-2xl bg-[#eaf0f2] flex items-center justify-center text-[#476d79]">
            <Sparkles className="w-7 h-7" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              <span className="text-slate-900">Content</span>
            </h1>
            <p className="text-slate-700">
              ForgeStudio AI · Create, review and publish content for {currentProperty.name}
            </p>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div>
        <nav aria-label="Sections" className="workspace-tabs">
          {tabs.map((tab) => {
            const Icon = tab.icon
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                aria-current={activeTab === tab.id ? 'page' : undefined}
              >
                <Icon className="w-4 h-4" />
                {tab.label}
              </button>
            )
          })}
        </nav>
      </div>

      {/* Tab Content */}
      <div hidden={activeTab !== 'campaigns'}>
        <CampaignWorkspace
          active={activeTab === 'campaigns'}
          onConnections={() => setActiveTab('connections')}
          initialBriefId={initialBriefId}
          key={`${currentProperty.id}:${initialAssetId ?? ''}`}
          propertyId={currentProperty.id}
          initialAssetId={initialAssetId}
        />
      </div>

      {activeTab === 'assets' && <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 text-sm">
          <p className="max-w-2xl">This library includes creative assets and approved community media. Review original files and usage rights before using drawings or photos in a campaign.</p>
          <Link className="console-action" href={`/dashboard/community?propertyId=${currentProperty.id}&section=files`}>Community files</Link>
          <Link className="console-action" href={`/dashboard/community?propertyId=${currentProperty.id}&section=files&setupPanel=folders#connected-folders`}>Drive and Dropbox</Link>
        </div>
        <AssetGallery key={currentProperty.id} propertyId={currentProperty.id} />
      </div>}

      {(activeTab === 'schedule' || scheduleDraft) && (
        <div hidden={activeTab !== 'schedule'}>
          <PublicationCalendar
            key={currentProperty.id}
            propertyId={currentProperty.id}
            onDraft={setScheduleDraft}
          />
        </div>
      )}

      {activeTab === 'results' && (
        <PublicationResults key={currentProperty.id} propertyId={currentProperty.id} />
      )}

      {activeTab === 'connections' && (
        <SocialConnections key={currentProperty.id} propertyId={currentProperty.id} />
      )}

      {activeTab === 'settings' && (
        <ForgeStudioConfig key={currentProperty.id} propertyId={currentProperty.id} />
      )}
    </div>
  )
}
