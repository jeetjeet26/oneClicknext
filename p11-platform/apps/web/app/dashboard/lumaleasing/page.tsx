'use client';
import {LumaAnswerTest} from '@/components/lumaleasing/LumaAnswerTest';
import {LumaConversationInbox} from '@/components/lumaleasing/LumaConversationInbox';

import {IntegrationReplacementPanel} from '@/components/lumaleasing/IntegrationReplacementPanel';
import {IntegrationInvitesPanel} from '@/components/lumaleasing/IntegrationInvitesPanel';
import {integrationFailureMessage} from '@/utils/services/integration-result-message';
import { usePropertyContext } from '@/components/layout/PropertyContext';
import { LumaLeasingConfig } from '@/components/lumaleasing/LumaLeasingConfig';
import {RequestEvidence}from '@/components/lumaleasing/RequestEvidence';
import { Troubleshooting } from '@/components/ui/list';
import { formatWhen, humanize } from '@/utils/format/display';
import { ReliabilityPanel } from '@/components/operations/ReliabilityPanel';
import {
ArrowUpRight,
Bot,
Calendar,
CheckCircle,
Eye,
Link,
MessageSquare,
Settings,
TrendingUp,
UserCheck,
Users,
XCircle
} from 'lucide-react';
import {PropertyTimezoneSetup} from '@/components/leads/PropertyTimezoneSetup';
import React,{ useEffect,useState } from 'react';

interface WidgetStats {
  widgetState?: 'unknown'|'unconfigured'|'inactive'|'active';
  publicName?: string|null;
  disclosuresApproved?: boolean|null;
  totalSessions: number;
  totalConversations: number;
  linkedSessions: number;
  uniqueLeads: number;
  tourBookingRate: number|null;
  asOf: string;
  complete: true;
  toursBooked: number;
  cancelledTours?: number|null;
  waitingHandoffs?: number|null;
  avgResponseTime: null;
  conversionRate: number|null;
}

interface RecentConversation {
  id: string;
  lead_name: string | null;
  lead_email: string | null;
  message_count: number;
  is_human_mode: boolean;
  created_at: string|null;
  last_message: string | null;
}

export default function LumaLeasingPage() {
  const { currentProperty,loading,hasLoadedProperties,properties,setProperty } = usePropertyContext()
  useEffect(() => {
    if(loading || !hasLoadedProperties) return
    const url = new URL(window.location.href);const target = url.searchParams.get('propertyId')
    if(target && (url.searchParams.has('success') || url.searchParams.has('error')) && properties.some(property => property.id === target)) {
      setProperty(target);url.searchParams.delete('propertyId');window.history.replaceState({},'',url.pathname+url.search)
    }
  }, [loading,hasLoadedProperties,properties,setProperty])
  if(loading) return <p role="status" className="p-6 text-sm text-muted-foreground">Loading property records…</p>
  if(!hasLoadedProperties) return <p role="alert" className="p-6 text-sm text-amber-700">Your property records are unavailable. Reload the page to try again.</p>
  return <LumaLeasingWorkspace key={currentProperty.id} />
}

function LumaLeasingWorkspace() {
  const { currentProperty } = usePropertyContext();
  const [params]=useState(()=>new URLSearchParams(typeof window==='undefined'?'':window.location.search))
  const requested=params.get('conversation')
  const initialConversation=requested&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requested)?requested:null
  const [activeTab, setActiveTab] = useState<'overview' | 'conversations' | 'integrations' | 'config'>(params.has('success')||params.has('error')?'integrations':initialConversation||params.get('tab')==='conversations'?'conversations':'overview');
  const [waiting,setWaiting]=useState(params.get('filter')==='needs-reply')
  const [testing,setTesting]=useState(false);
  const [previewRequested,setPreviewRequested] = useState(false);
  const [connectionError,setConnectionError] = useState<string|null>(params.get('error'));
  const [selectedConversation,setSelectedConversation]=useState<string|null>(initialConversation);
  const [stats, setStats] = useState<WidgetStats | null>(null);
  const [conversations, setConversations] = useState<RecentConversation[]>([]);
  const [loading, setLoading] = useState(true);

  const [loadError,setLoadError] = useState(false)
  const [revision,setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const load = async () => {
      try {
        const response=await fetch(`/api/lumaleasing/admin/stats?propertyId=${currentProperty.id}`,{signal:controller.signal,cache:'no-store'});
        if(!response.ok)throw new Error('Overview unavailable');
        const data=await response.json();if(data.complete!==true||data.propertyId!==currentProperty.id)throw new Error('Complete overview unavailable');
        if(active){setStats(data);setConversations(data.conversations)}
      } catch {if(active) setLoadError(true)}
      finally {if(active) setLoading(false)}
    }
    void load()
    return ()=>{active=false;controller.abort()}
  }, [currentProperty.id,revision])

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4">
          <div className="console-icon-tile">
            <MessageSquare aria-hidden="true" className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-foreground">Conversations</h1>
            <p className="text-muted-foreground">LumaLeasing · Conversations, tours and leasing support for {currentProperty.name}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
        <button type="button" className="console-action" aria-expanded={testing} aria-controls="luma-answer-test" onClick={()=>setTesting(value=>!value)}>
          <Bot size={16}/>{testing?'Close test chat':'Test answers'}
        </button>
        {activeTab !== 'config' && <button type="button" className="console-action" onClick={() => {setPreviewRequested(true);setActiveTab('config')}}><Eye size={16}/>Preview widget</button>}
        </div>
      </div>

      {stats && !loadError && !loading && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-card px-4 py-3 text-sm">
        <strong>{stats.widgetState==='active'?'Widget active':stats.widgetState==='inactive'?'Widget off':stats.widgetState==='unconfigured'?'Widget not configured':'Widget status unavailable'}</strong>
        {stats.widgetState==='unconfigured'&&activeTab!=='config'&&<button type="button" className="underline" onClick={()=>setActiveTab('config')}>Set up widget</button>}
        {stats.publicName && <span>{stats.publicName}</span>}
        {stats.publicName===null&&<a className="underline" href={`/dashboard/community?propertyId=${currentProperty.id}&section=facts`}>Check the public name</a>}
        {stats.disclosuresApproved===false&&<a className="text-amber-800 underline" href={`/dashboard/community?propertyId=${currentProperty.id}&section=checklist`}>Review disclosures before launch. No current approval found.</a>}
        {stats.disclosuresApproved===null&&<span>Disclosure status unavailable</span>}
      </div>}
      {testing&&<LumaAnswerTest key={currentProperty.id} propertyId={currentProperty.id}/>}
      {connectionError && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <p className="font-semibold">Connection needs attention</p>
        <p>{integrationFailureMessage(connectionError)}</p>
        <button type="button" className="mt-2 underline" onClick={()=>{setConnectionError(null);const url=new URL(window.location.href);url.searchParams.delete('error');window.history.replaceState({},'',url.pathname+url.search)}}>Dismiss connection message</button>
      </div>}
      {/* Tabs */}
      <div>
        <div className="workspace-tabs">
          {[
            { id: 'overview', label: 'Overview', icon: TrendingUp },
            { id: 'conversations', label: 'Conversations', icon: MessageSquare },
            { id: 'integrations', label: 'Integrations', icon: Link },
            { id: 'config', label: 'Configuration', icon: Settings },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              aria-pressed={activeTab === id}
              onClick={() => {setPreviewRequested(false);setWaiting(false);setSelectedConversation(null);setActiveTab(id as typeof activeTab)}}

            >
              <Icon className="w-4 h-4" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'overview' && <>
        <ReliabilityPanel key={currentProperty.id} propertyId={currentProperty.id} area="luma" />
      <Troubleshooting><RequestEvidence key={`requests-${currentProperty.id}`} propertyId={currentProperty.id}/></Troubleshooting>
      </>}
      {activeTab === 'overview' && loading && <p role="status" className="text-sm text-muted-foreground">Loading conversation records…</p>}
      {activeTab === 'overview' && loadError && <div role="alert" className="rounded-xl border border-amber-200 p-4 text-sm text-amber-800">
        Conversation records could not be loaded. <button type="button" className="underline" onClick={()=>{setLoading(true);setLoadError(false);setRevision(value=>value+1)}}>Try again</button>
      </div>}
      {/* Content */}
      {activeTab === 'overview' && !loading && !loadError && stats && (
        <div className="space-y-6">
          <p className="text-sm text-muted-foreground">All time · Updated {formatWhen(stats.asOf)}</p>
          {/* Stats Grid */}
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
            <StatCard
              label="Chat sessions"
              value={stats.totalSessions}
              icon={Eye}
            />
            <StatCard
              label="Unique leads linked"
              value={stats.uniqueLeads}
              icon={Users}
            />
            <StatCard
              label={stats.cancelledTours==null?'Bookings including cancellations':'Bookings excluding cancellations'}
              value={stats.cancelledTours==null?stats.toursBooked:stats.toursBooked-stats.cancelledTours}
              icon={Calendar}
            />
            <StatCard
              label={stats.linkedSessions+" of "+stats.totalSessions+" sessions linked to leads, including repeat visits"}
              value={stats.conversionRate===null?'No sessions':`${stats.conversionRate}%`}
              icon={TrendingUp}
            />
          </div>

          {/* Recent Activity */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            {/* Recent Conversations */}
            <div className="bg-card rounded-xl shadow-sm border border-border p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-semibold text-foreground">Newest widget conversations</h3>
                <button
                  onClick={() => {setSelectedConversation(null);setActiveTab('conversations')}}
                  className="text-sm text-primary hover:text-accent-foreground flex items-center gap-1"
                >
                  View all <ArrowUpRight className="w-3 h-3" />
                </button>
              </div>
              
              {conversations.length === 0 ? (
                <div className="text-center py-8">
                  <MessageSquare className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                  <p className="text-muted-foreground">No conversations yet</p>
                  <p className="text-sm text-slate-400">Conversations will appear here once visitors start chatting</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {conversations.slice(0, 5).map((conv) => (
                    <button key={conv.id} type="button" aria-label={`Open recent conversation: ${conv.lead_name||conv.lead_email||'Anonymous visitor'}`} onClick={()=>{setWaiting(false);setSelectedConversation(conv.id);setActiveTab('conversations')}} className="w-full text-left flex items-center gap-3 p-3 rounded-lg hover:bg-muted transition-colors">
                      <div className={`w-10 h-10 rounded-full flex items-center justify-center ${
                        conv.is_human_mode 
                          ? 'bg-amber-100 text-amber-600' 
                          : 'bg-accent text-primary'
                      }`}>
                        {conv.is_human_mode ? <UserCheck className="w-5 h-5" /> : <Bot className="w-5 h-5" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-foreground truncate">
                          {conv.lead_name || conv.lead_email || 'Anonymous Visitor'}
                        </p>
                        <p className="text-sm text-muted-foreground truncate">
                          {conv.last_message || 'No messages'}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-slate-400">
                          {conv.created_at?new Date(conv.created_at).toLocaleDateString():'Time not recorded'}
                        </p>
                        <p className="text-xs text-muted-foreground">{conv.message_count} messages</p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Quick Stats */}
            <div className="bg-card rounded-xl shadow-sm border border-border p-6">
              <h3 className="font-semibold text-foreground mb-4">Performance</h3>
              
              <div className="space-y-4">
                <button className="flex w-full items-center justify-between gap-3 rounded-lg bg-muted p-4 text-left" onClick={()=>{setWaiting(true);setSelectedConversation(null);setActiveTab('conversations')}}>
                  <span><strong className="text-sm">Unanswered team chats</strong><span className="block text-xs underline">Open all unanswered conversations</span></span>
                  <span className="font-semibold">{stats.waitingHandoffs??'Unknown'}</span>
                </button>
                <div className="flex items-center justify-between gap-3 rounded-lg bg-muted p-4 text-sm"><span>Cancelled bookings</span><strong>{stats.cancelledTours??'Unknown'}</strong></div>
                <div className="flex items-center justify-between p-4 bg-muted rounded-lg">
                  <div className="flex items-center gap-3">
                    <Calendar className="w-5 h-5 text-muted-foreground" />
                    <div>
                      <p className="text-sm font-medium text-foreground">Tour booking rate</p>
                      <p className="text-xs text-muted-foreground">Distinct linked leads with a non-cancelled Luma booking</p>
                    </div>
                  </div>
                  <p className={stats.tourBookingRate === null ? "text-right text-sm text-muted-foreground" : "text-right text-lg font-semibold text-foreground"}>
                    {stats.tourBookingRate===null?'No linked leads':`${stats.tourBookingRate}%`}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'conversations' && <LumaConversationInbox initialWaiting={waiting} propertyId={currentProperty.id} initialConversationId={selectedConversation}/> }

      {activeTab === 'integrations' && (
        <IntegrationsPanel propertyId={currentProperty.id} />
      )}

      {activeTab === 'config' && <LumaLeasingConfig initiallyPreview={previewRequested} onStatusChange={()=>setRevision(v=>v+1)} />}
    </div>
  );
}

function StatCard({ label, value, icon: Icon }: {
  label: string;
  value: number | string;
  icon: React.ElementType;
}) {
  return (
    <div className="bg-card rounded-xl shadow-sm border border-border p-6">
      <div className="flex items-center justify-between mb-4">
        <div className="console-icon-tile">
          <Icon className="w-5 h-5" />
        </div>
      </div>
      <p className={typeof value === 'string' && !value.endsWith('%') ? 'text-sm text-muted-foreground' : 'text-2xl font-bold text-foreground'}>{value}</p>
      <p className="text-sm text-muted-foreground">{label}</p>
    </div>
  );
}

function IntegrationsPanel({ propertyId }: { propertyId: string }) {
  const [calendarStatus, setCalendarStatus] = useState<{
    connected: boolean;
    state?: 'connected' | 'reconnect_required' | 'disconnected' | 'setup_required';
    timezone?: string | null;
    timezone_setup_required?: boolean;
    provider?: 'google' | 'microsoft';
    account_email?: string;
    email?: string;
    token_status?: string;
  } | null>(null);
  const [emailStatus, setEmailStatus] = useState<{
    connected: boolean;
    state?: 'connected' | 'reconnect_required' | 'disconnected';
    provider?: 'google' | 'microsoft';
    account_email?: string;
    email?: string;
    token_status?: string;
  } | null>(null);

  const [revision, setRevision] = useState(0);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusErrors, setStatusErrors] = useState({calendar: '', email: ''});
  function refreshConnections(){
    setStatusLoading(true);setCalendarStatus(null);setEmailStatus(null);
    setStatusErrors({calendar: '', email: ''});setRevision(value=>value+1)
  }
  useEffect(() => {
    const controller = new AbortController();
    const load = async (kind: 'calendar' | 'email') => {
      try {
        const response = await fetch(`/api/lumaleasing/${kind}/status?propertyId=${propertyId}`, {signal: controller.signal, cache: 'no-store'});
        if(!response.ok) throw new Error('Status unavailable');
        const status = await response.json();
        if(!controller.signal.aborted) (kind === 'calendar' ? setCalendarStatus : setEmailStatus)(status);
      } catch {
        if(!controller.signal.aborted) setStatusErrors(previous => ({...previous, [kind]: 'Connection status is unavailable. Retry before changing this account.'}));
      }
    };
    void Promise.all([load('calendar'), load('email')]).finally(() => {if(!controller.signal.aborted) setStatusLoading(false)});
    return () => controller.abort();
  }, [propertyId, revision]);

  const cards = [
    {
      key: 'google-calendar',
      title: 'Google Calendar',
      description: 'Connect Google Calendar for tour availability and booking events.',
      provider: 'google' as const,
      capability: 'calendar' as const,
      connectHref: `/api/lumaleasing/calendar/connect?propertyId=${propertyId}&provider=google`,
    },
    {
      key: 'microsoft-calendar',
      title: 'Outlook Calendar / Teams',
      description: 'Connect Microsoft Outlook Calendar for tour scheduling and optional Teams links.',
      provider: 'microsoft' as const,
      capability: 'calendar' as const,
      connectHref: `/api/lumaleasing/calendar/connect?propertyId=${propertyId}&provider=microsoft`,
    },
    {
      key: 'google-email',
      title: 'Gmail inbox',
      description: 'Connect Gmail for outbound email and inbound lead reply sync.',
      provider: 'google' as const,
      capability: 'email' as const,
      connectHref: `/api/lumaleasing/email/connect?propertyId=${propertyId}&provider=google`,
    },
    {
      key: 'microsoft-email',
      title: 'Outlook mail',
      description: 'Connect Microsoft Outlook Mail for outbound email and inbox reply sync.',
      provider: 'microsoft' as const,
      capability: 'email' as const,
      connectHref: `/api/lumaleasing/email/connect?propertyId=${propertyId}&provider=microsoft`,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="bg-card rounded-xl shadow-sm border border-border p-6">
        <h3 className="text-lg font-semibold text-foreground">Calendar and email integrations</h3>
        <p className="text-sm text-muted-foreground mt-1">
          Connect directly if you have access, or copy an external auth link for a client to authorize one property without a P11 login.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {cards.map((card) => {
          const status = card.capability === 'calendar' ? calendarStatus : emailStatus;
          const matchesConnectedProvider =
            status?.provider === card.provider && status.state !== 'disconnected';
          const isHealthy = matchesConnectedProvider && status?.state === 'connected';
          const statusError = statusErrors[card.capability];
          const needsSetup = card.capability === 'calendar' && matchesConnectedProvider && calendarStatus?.timezone_setup_required;
          const needsReconnect = matchesConnectedProvider && status?.state === 'reconnect_required';
          const accountEmail = status?.account_email || status?.email;

          return (
            <div key={card.key} className="bg-card rounded-xl shadow-sm border border-border p-6">
              <div className="flex items-start gap-4">
                <div className="flex-1">
                  <h4 className="font-semibold text-foreground">{card.title}</h4>
                  <p className="text-sm text-muted-foreground mt-1">{card.description}</p>
                  {statusLoading && <p role="status" className="mt-3 text-sm text-muted-foreground">Loading connection status…</p>}
                  {statusError && <div role="alert" className="mt-3 text-sm text-red-700"><p>{statusError}</p><button type="button" onClick={refreshConnections} className="mt-2 underline">Retry {card.title} status</button></div>}
                  {matchesConnectedProvider && (
                    <div className={`mt-3 rounded-lg border px-3 py-2 text-sm ${
                      isHealthy
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-amber-50 border-amber-200 text-amber-800'
                    }`}>
                      <div className="flex items-center gap-2 font-medium">
                        {isHealthy ? (
                          <CheckCircle className="w-4 h-4" />
                        ) : (
                          <XCircle className="w-4 h-4" />
                        )}
                        {isHealthy ? 'Connected' : status?.state === 'setup_required' ? 'Timezone setup required' : 'Reconnect required'}
                      </div>
                      {accountEmail && (
                        <p className="mt-1 text-xs">{accountEmail}</p>
                      )}
                      {status?.token_status && (
                        <p className="mt-1 text-xs">{status.token_status === 'refresh_unconfirmed' ? 'Renewal could not be confirmed. Reconnect this account.' : status.token_status === 'healthy' && !isHealthy ? 'Access needs attention' : `Access: ${humanize(status.token_status)}`}</p>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {needsSetup && <div className="mt-4"><PropertyTimezoneSetup key={propertyId} propertyId={propertyId} onSaved={refreshConnections}/></div>}
              {card.capability === 'calendar' && matchesConnectedProvider && calendarStatus?.timezone && <p className="mt-3 text-sm text-muted-foreground">Tour timezone: {calendarStatus.timezone}</p>}
              <div className="flex flex-wrap gap-2 mt-5">
                <button
                  onClick={() => window.location.href = card.connectHref}
                  disabled={statusLoading || !!statusError}
                  className="console-action-primary"
                >
                  {needsReconnect ? 'Reconnect' : matchesConnectedProvider ? 'Reconnect' : 'Connect'}
                </button>

              </div>
            </div>
          );
        })}
      </div>
      <IntegrationReplacementPanel key={`replacement-${propertyId}`} propertyId={propertyId}/>
      <IntegrationInvitesPanel key={propertyId} propertyId={propertyId}/>
    </div>
  );
}

