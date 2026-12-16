'use client';
import { inquiryOutcomesHref, reportOutcomeScope } from '@/utils/delivery/outcome-scope'
import { leadCsv, loadExportRows } from '@/utils/leads/export'
import { pageSelection, pageAfterRefresh, leadStage } from '@/utils/leads/lead-queue'
import { LeadSyncReview, readDestination } from '@/components/leads/LeadSyncReview'
import { label } from '@/utils/format/display'
import { syncLeadBatch } from '@/utils/crm/prepare-lead-batch';
import {LumaConversationInbox} from '@/components/lumaleasing/LumaConversationInbox';
import { LeadRecordEditor, LeadRecordRecovery, LeadRecordHistory, LeadFollowupControls } from '@/components/leads/LeadRecordControls';
import { useLeadRecords, type RecordLead, type LeadRecordController } from '@/utils/leads/use-lead-records';
import { WorkflowDeliveryHistory } from '@/components/leads/WorkflowDeliveryHistory';
import { TourScheduleDeliveryHistory } from '@/components/leads/TourScheduleDeliveryHistory';
import { TourReminderHistory } from '@/components/leads/TourReminderHistory';
import { TourScheduleForm } from '@/components/leads/TourScheduleForm';
import type { ScheduleResult, ScheduleHistory } from '@/utils/services/tour-scheduling';
import { useState, useEffect, useCallback, useRef, Fragment } from 'react';
import type { TourCorrection } from '@/utils/services/tour-outcomes';
import { TourOutcomeForm, type SavedTourOutcome } from '@/components/leads/TourOutcomeForm';
import { usePropertyContext } from '@/components/layout/PropertyContext';
import { Mail, Phone, Calendar, RefreshCw, Sparkles, X, MessageSquare, CheckCircle2, Clock, Home, XCircle, Plus, Zap, Pause, Play, Square, Send, BedDouble, FileText, MapPin, Settings, Link2, Loader2, SkipForward, AlertTriangle } from 'lucide-react';
import { formatDistanceToNow, format, parseISO, isAfter } from 'date-fns';
import { TourScheduleModal } from '@/components/leads/TourScheduleModal';
import { ActivityTimeline } from '@/components/leads/ActivityTimeline';
type Lead = RecordLead;
type TourLead = {
    id: string;
    first_name: string;
    last_name: string;
    email?: string;
    phone?: string;
    property_id: string;
};
type LeadsResponse = {
    leads: Lead[];
    crmState?: 'missing'|'ready'|'incomplete';
    hash: string;
    canManage: boolean;
    pagination: {
        page: number;
        limit: number;
        total: number;
        totalPages: number;
    };
    filters: {
        sources: string[];
        statuses: string[];
    };
    statusSummary: Record<string, number>;
};
type Workflow = {
    id: string;
    current_step: number;
    status: 'active' | 'paused' | 'completed' | 'converted' | 'stopped';
    last_action_at: string;
    next_action_at: string | null;
    workflow?: {
        name: string;
        steps: Array<{
            id: number;
            delay_hours: number;
            action: string;
            template_slug: string;
        }>;
    };
    action_visibility?: {
        counts: {
            pending: number;
            skipped: number;
            retried: number;
            paused: number;
            failed: number;
        };
        recent_issues: Array<{
            id: string;
            step_number: number;
            action_type: string;
            status: 'failed' | 'skipped';
            created_at: string | null;
            error_message: string | null;
        }>;
    };
};
type Tour = {
    timezone?: string | null;
    starts_at?: string | null;
    no_show_review?: import('@/utils/services/tour-noshow').NoShowReview | null;
    schedule_version: number;
    schedule_change?: ScheduleHistory | null;
    id: string;
    tour_date: string;
    tour_time: string;
    tour_type: 'in_person' | 'virtual' | 'self_guided';
    status: 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show';
    correction?: TourCorrection | null;
    outcome_notes?: string | null;
    notes?: string;
    created_at: string;
};
const TOUR_TYPE_CONFIG = {
    in_person: { label: 'In-Person', icon: MapPin, color: 'text-primary bg-accent' },
    virtual: { label: 'Virtual', icon: Calendar, color: 'text-purple-600 bg-purple-100' },
    self_guided: { label: 'Self-Guided', icon: Home, color: 'text-emerald-600 bg-emerald-100' },
};
const TOUR_STATUS_CONFIG = {
    scheduled: { label: 'Scheduled', color: 'bg-blue-100 text-blue-700' },
    confirmed: { label: 'Confirmed', color: 'bg-emerald-100 text-emerald-700' },
    completed: { label: 'Completed', color: 'bg-secondary text-card-foreground' },
    cancelled: { label: 'Cancelled', color: 'bg-red-100 text-red-700' },
    no_show: { label: 'No show', color: 'bg-amber-100 text-amber-700' },
};
const STATUS_CONFIG = {
    new: {
        label: 'New',
        color: 'bg-blue-100 text-blue-700 border-blue-200',
        icon: Sparkles,
        bgLight: 'bg-blue-50'
    },
    contacted: {
        label: 'Contacted',
        color: 'bg-amber-100 text-amber-700 border-amber-200',
        icon: MessageSquare,
        bgLight: 'bg-amber-50'
    },
    tour_booked: {
        label: 'Tour booked',
        color: 'bg-purple-100 text-purple-700 border-purple-200',
        icon: Calendar,
        bgLight: 'bg-purple-50'
    },
    toured: {
        label: 'Toured',
        color: 'bg-accent text-accent-foreground border-indigo-200',
        icon: CheckCircle2,
        bgLight: 'bg-accent'
    },
    leased: {
        label: 'Leased',
        color: 'bg-emerald-100 text-emerald-700 border-emerald-200',
        icon: CheckCircle2,
        bgLight: 'bg-emerald-50'
    },
    lost: {
        label: 'Lost',
        color: 'bg-secondary text-muted-foreground border-border',
        icon: XCircle,
        bgLight: 'bg-muted'
    },
};
const UNKNOWN_STATUS = { label: 'Unrecognized status', color: 'bg-secondary text-muted-foreground border-border', icon: AlertTriangle, bgLight: 'bg-muted' };
const WORKFLOW_STATUS_CONFIG = {
    active: { label: 'Active', color: 'bg-green-100 text-green-700', icon: Zap },
    paused: { label: 'Paused', color: 'bg-amber-100 text-amber-700', icon: Pause },
    completed: { label: 'Completed', color: 'bg-blue-100 text-blue-700', icon: CheckCircle2 },
    converted: { label: 'Converted', color: 'bg-emerald-100 text-emerald-700', icon: CheckCircle2 },
    stopped: { label: 'Stopped', color: 'bg-secondary text-muted-foreground', icon: Square },
};
function StatusBadge({ status }: {
    status: Lead['status'];
}) {
    const {currentProperty} = usePropertyContext();
    const config = STATUS_CONFIG[status] || UNKNOWN_STATUS;
    const Icon = config.icon;
    return (<span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${config.color}`}>
      <Icon size={12}/>
      {leadStage(status,currentProperty.model?.transaction)}
    </span>);
}
function ScoreBadge({ score }: {
    score?: number | null;
    bucket?: string | null;
}) {
    if (score == null)
        return null;
    const getColor = () => {
        if (score >= 70)
            return 'bg-emerald-100 text-emerald-700 border-emerald-200';
        if (score >= 45)
            return 'bg-amber-100 text-amber-700 border-amber-200';
        return 'bg-secondary text-muted-foreground border-border';
    };
    return (<span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border ${getColor()}`}>
      <Zap size={10}/>
      {score}
    </span>);
}
function LeadRow({ crmReady, lead, onStatusChange, onSelect, isSelected, onToggleSelect, canManage }: {
    lead: Lead;
    crmReady: boolean;
    onStatusChange: (leadId: string, status: Lead['status']) => void;
    onSelect: (lead: Lead) => void;
    isSelected: boolean;
    onToggleSelect: (leadId: string) => void;
    canManage: boolean;
}) {
    const {currentProperty}=usePropertyContext();
    const model=currentProperty.model?.transaction;
    const name=[lead.first_name,lead.last_name].filter(Boolean).join(' ')||lead.email||lead.phone||'Unnamed lead';
    const contact=lead.last_contacted_at ? new Date(lead.last_contacted_at) : null;
    const getCRMSyncBadge = () => {
        if (!lead.crm_sync_status || (!crmReady && ['pending','retrying'].includes(lead.crm_sync_status)))
            return null;
        const syncConfig = {
            pending: { icon: Loader2, color: 'text-amber-600', bg: 'bg-amber-50', label: lead.external_crm_id ? 'In CRM · update pending' : 'Pending sync' },
            retrying: { icon: Loader2, color: 'text-orange-600', bg: 'bg-orange-50', label: 'Retrying' },
            created: { icon: CheckCircle2, color: 'text-emerald-600', bg: 'bg-emerald-50', label: 'Synced' },
            linked: { icon: Link2, color: 'text-blue-600', bg: 'bg-blue-50', label: 'Linked' },
            failed: { icon: XCircle, color: 'text-red-600', bg: 'bg-red-50', label: 'Failed' },
            skipped: { icon: SkipForward, color: 'text-slate-400', bg: 'bg-muted', label: 'Skipped' },
            dead_lettered: { icon: AlertTriangle, color: 'text-red-700', bg: 'bg-red-100', label: 'CRM delivery needs attention' },
        };
        const syncStatus = syncConfig[lead.crm_sync_status];
        if (!syncStatus)
            return null;
        const SyncIcon = syncStatus.icon;
        return (<div className={`inline-flex items-center gap-1 px-2 py-0.5 ${syncStatus.bg} rounded text-xs`}>
        <SyncIcon size={12} className={syncStatus.color}/>
        <span className={syncStatus.color}>{syncStatus.label}</span>
      </div>);
    };
    return <li className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-3 py-3 md:px-4 lg:grid-cols-[auto_minmax(0,2fr)_minmax(8rem,1fr)_minmax(8rem,1fr)_auto]">
      <input type="checkbox" aria-label={'Select '+name} disabled={!canManage} checked={isSelected} onChange={() => onToggleSelect(lead.id)} className="h-5 w-5 cursor-pointer"/>
      <div className="min-w-0 space-y-1">
        <button className="text-left font-semibold break-words hover:underline" onClick={()=>onSelect(lead)}>{name}</button> <ScoreBadge score={lead.score} bucket={lead.score_bucket}/>
        <p className="break-all text-sm text-muted-foreground">{lead.email}{lead.phone && <a className="ml-1 inline-flex items-center gap-1 underline" href={'tel:'+lead.phone}><Phone size={12}/>{lead.phone}</a>}</p>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{label(lead.source)} {getCRMSyncBadge()}</div>
      </div>
      <div className="col-start-2 min-w-0 lg:col-start-auto">
        <select className="min-h-10 w-full max-w-48 rounded-lg border border-border bg-card px-2 text-sm" aria-label={'Status for '+name} disabled={!canManage} value={lead.status} onChange={e=>onStatusChange(lead.id,e.target.value as Lead['status'])}>
          {Object.keys(STATUS_CONFIG).filter(key=>key!=='lost'&&(key!=='leased'||lead.status===key||model==='rental'||model==='commercial_lease')).map(key=><option key={key} value={key}>{leadStage(key,model)}</option>)}
          <optgroup label="Closed outcome"><option value="lost">Lost</option></optgroup>
        </select>
      </div>
      <div className="col-span-2 col-start-2 text-sm lg:col-span-1 lg:col-start-auto">
        <span className="text-xs text-muted-foreground">Last contacted </span>
        {contact&&Number.isFinite(contact.getTime())?<time className="block" dateTime={contact.toISOString()} title={contact.toLocaleString()}>{formatDistanceToNow(contact,{addSuffix:true})}</time>:<span className="font-medium">No contact recorded</span>}
      </div>
      <button aria-label={'Open lead '+name} onClick={()=>onSelect(lead)} className="console-action col-start-3 row-start-1 lg:col-start-auto lg:row-start-auto">Open</button>
    </li>
}
function WorkflowStatus({ workflow, onAction, busy }: {
    busy: boolean;
    workflow: Workflow | null;
    onAction: (action: 'pause' | 'resume' | 'stop') => void;
}) {
    if (!workflow) {
        return (<div className="bg-muted rounded-xl p-4 text-center">
        <Zap className="mx-auto text-slate-300 mb-2" size={24}/>
        <p className="text-sm text-muted-foreground">No active automation</p>
      </div>);
    }
    const config = WORKFLOW_STATUS_CONFIG[workflow.status];
    const Icon = config.icon;
    const steps = workflow.workflow?.steps || [];
    const totalSteps = steps.length;
    const currentStep = workflow.current_step;
    return (<div className="bg-gradient-to-br from-slate-50 to-indigo-50/30 rounded-xl p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Zap className="text-amber-500" size={18}/>
          <span className="font-medium text-foreground text-sm">
            {workflow.workflow?.name || 'Automation'}
          </span>
        </div>
        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${config.color}`}>
          <Icon size={10}/>
          {config.label}
        </span>
      </div>

      {/* Progress */}
      <div className="mb-3">
        <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
          <span>Step {Math.min(currentStep + 1, totalSteps)} of {totalSteps}</span>
          {workflow.next_action_at && workflow.status === 'active' && (<span>Next: {formatDistanceToNow(new Date(workflow.next_action_at), { addSuffix: true })}</span>)}
        </div>
        <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
          <div className="h-full bg-gradient-to-r from-indigo-500 to-purple-500 transition-all duration-500" style={{ width: `${totalSteps ? (currentStep / totalSteps) * 100 : 0}%` }}/>
        </div>
      </div>

      {/* Steps */}
      <div className="space-y-1.5 mb-3">
        {steps.slice(0, 3).map((step, i) => (<div key={`${i}:${step.id ?? step.action}`} className={`flex items-center gap-2 text-xs ${i < currentStep
                ? 'text-emerald-600'
                : i === currentStep
                    ? 'text-primary font-medium'
                    : 'text-slate-400'}`}>
            {i < currentStep ? (<CheckCircle2 size={12}/>) : i === currentStep ? (<div className="w-3 h-3 border-2 border-ring rounded-full animate-pulse"/>) : (<div className="w-3 h-3 border border-input rounded-full"/>)}
            <span className="capitalize">{step.action}</span>
            <span className="text-slate-400">
              (+{step.delay_hours}h)
            </span>
          </div>))}
        {steps.length > 3 && (<p className="text-xs text-slate-400 pl-5">+{steps.length - 3} more steps</p>)}
      </div>

      {workflow.action_visibility && (<div className="mb-3 rounded-lg border border-border bg-white/70 p-3">
          <div className="grid grid-cols-5 gap-2 text-center text-xs">
            {([
                ['Pending', workflow.action_visibility.counts.pending, 'text-card-foreground bg-secondary'],
                ['Skipped', workflow.action_visibility.counts.skipped, 'text-muted-foreground bg-secondary'],
                ['Retried', workflow.action_visibility.counts.retried, 'text-accent-foreground bg-accent'],
                ['Paused', workflow.action_visibility.counts.paused, 'text-amber-700 bg-amber-100'],
                ['Failed', workflow.action_visibility.counts.failed, 'text-red-700 bg-red-100'],
            ] as const).map(([label, count, style]) => (<div key={label}>
                <p className="text-muted-foreground">{label}</p>
                <p className={`mt-1 rounded px-1.5 py-0.5 font-semibold ${style}`}>{count}</p>
              </div>))}
          </div>

          {workflow.action_visibility.recent_issues.length > 0 && (<div className="mt-3 space-y-1.5">
              {workflow.action_visibility.recent_issues.map((issue) => (<div key={issue.id} className="flex items-start gap-2 rounded bg-amber-50 px-2 py-1.5">
                  <AlertTriangle size={12} className="mt-0.5 text-amber-700"/>
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-amber-900">
                      Step {issue.step_number + 1} {issue.action_type} {issue.status}
                    </p>
                    {issue.error_message && (<p className="truncate text-xs text-amber-800">{issue.error_message}</p>)}
                  </div>
                </div>))}
            </div>)}
        </div>)}

      {/* Actions */}
      {(workflow.status === 'active' || workflow.status === 'paused') && (<div className="flex gap-2">
          {workflow.status === 'active' ? (<button disabled={busy} onClick={() => onAction('pause')} className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-700 bg-amber-100 rounded-lg hover:bg-amber-200 transition-colors">
              <Pause size={12}/>
              Pause
            </button>) : (<button disabled={busy} onClick={() => onAction('resume')} className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-100 rounded-lg hover:bg-emerald-200 transition-colors">
              <Play size={12}/>
              Resume
            </button>)}
          <button disabled={busy} onClick={() => onAction('stop')} className="flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-muted-foreground bg-secondary rounded-lg hover:bg-slate-200 transition-colors">
            <Square size={12}/>
            Stop
          </button>
        </div>)}
    </div>);
}

function SendMessageModal({ isOpen, onClose, lead, onSent }: {
    isOpen: boolean;
    onClose: () => void;
    lead: Lead;
    propertyId: string;
    onSent: () => void;
}) {
    const [channel, setChannel] = useState<'sms' | 'email'>(lead.phone?'sms':'email');
    const [message, setMessage] = useState('');
    const [subject, setSubject] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const handleSend = async () => {
        if (!message.trim())
            return;
        setLoading(true);
        setError(null);
        try {
            const response = await fetch(`/api/leads/${lead.id}/send-message`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    channel,
                    message: message.trim(),
                    subject: channel === 'email' ? subject.trim() : undefined,
                }),
            });
            const data = await response.json();
            if (!response.ok) {
                throw new Error(data.error || 'Failed to send message');
            }
            setMessage('');
            setSubject('');
            onSent();
            onClose();
        }
        catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to send');
        }
        finally {
            setLoading(false);
        }
    };
    if (!isOpen)
        return null;
    const canSendSMS = !!lead.phone;
    const canSendEmail = !!lead.email;
    return (<>
      <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[60]" onClick={onClose}/>
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
        <div className="modal-light-mode bg-card rounded-2xl shadow-2xl max-h-[90dvh] overflow-y-auto w-full max-w-md animate-in fade-in zoom-in-95 duration-200">
          <div className="border-b border-border px-6 py-4 flex items-center justify-between">
            <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
              <Send className="text-primary" size={20}/>
              Send message
            </h3>
            <button onClick={onClose} className="p-2 hover:bg-secondary rounded-lg transition-colors">
              <X size={20} className="text-muted-foreground"/>
            </button>
          </div>

          <div className="p-6 space-y-4">
            {/* Channel Selection */}
            <div>
              <label className="block text-sm font-medium text-card-foreground mb-2">
                Send via
              </label>
              <div className="flex gap-2">
                <button onClick={() => setChannel('sms')} disabled={!canSendSMS} className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border text-sm font-medium transition-all ${channel === 'sms'
            ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
            : 'border-border text-muted-foreground hover:bg-muted'} disabled:opacity-50 disabled:cursor-not-allowed`}>
                  <Phone size={16}/>
                  SMS
                </button>
                <button onClick={() => setChannel('email')} disabled={!canSendEmail} className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border text-sm font-medium transition-all ${channel === 'email'
            ? 'border-blue-500 bg-blue-50 text-blue-700'
            : 'border-border text-muted-foreground hover:bg-muted'} disabled:opacity-50 disabled:cursor-not-allowed`}>
                  <Mail size={16}/>
                  Email
                </button>
              </div>
              {!canSendSMS && !canSendEmail && (<p className="text-xs text-red-500 mt-1">Lead has no contact information</p>)}
            </div>

            {/* Recipient */}
            <div className="bg-muted rounded-lg px-4 py-3">
              <p className="text-xs text-muted-foreground mb-1">To</p>
              <p className="text-sm font-medium text-foreground">
                {lead.first_name} {lead.last_name}
              </p>
              <p className="text-sm text-muted-foreground">
                {channel === 'sms' ? lead.phone : lead.email}
              </p>
            </div>

            {/* Subject (email only) */}
            {channel === 'email' && (<div>
                <label className="block text-sm font-medium text-card-foreground mb-1.5">
                  Subject
                </label>
                <input type="text" value={subject} onChange={e => setSubject(e.target.value)} placeholder="Re: Your inquiry about..." className="w-full px-3 py-2.5 border border-input rounded-lg bg-card text-foreground placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-ring/20 focus:border-ring"/>
              </div>)}

            {/* Message */}
            <div>
              <label className="block text-sm font-medium text-card-foreground mb-1.5">
                Message
              </label>
              <textarea value={message} onChange={e => setMessage(e.target.value)} rows={channel === 'sms' ? 3 : 5} placeholder={channel === 'sms'
            ? "Hi! Just following up on your inquiry..."
            : "Hi,\n\nThank you for your interest in..."} className="w-full px-3 py-2.5 border border-input rounded-lg bg-card text-foreground placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-ring/20 focus:border-ring resize-none"/>
              {channel === 'sms' && (<p className="text-xs text-slate-400 mt-1">
                  {message.length}/160 characters
                </p>)}
            </div>

            {error && (<div className="bg-red-50 text-red-700 text-sm px-4 py-2 rounded-lg">
                {error}
              </div>)}

            {/* Actions */}
            <div className="flex gap-3 pt-2">
              <button onClick={onClose} className="flex-1 px-4 py-2.5 border border-border text-card-foreground rounded-lg hover:bg-muted transition-colors font-medium">
                Cancel
              </button>
              <button onClick={handleSend} disabled={loading || !message.trim() || (channel === 'sms' && !canSendSMS) || (channel === 'email' && !canSendEmail)} className="flex-1 px-4 py-2.5 bg-primary text-primary-foreground rounded-lg hover:brightness-95 transition-colors font-medium disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2">
                {loading ? (<>
                    <RefreshCw size={16} className="animate-spin"/>
                    Sending...
                  </>) : (<>
                    <Send size={16}/>
                    Send {channel === 'sms' ? 'SMS' : 'Email'}
                  </>)}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>);
}
function TourNoShowReview({ review }: {
    review: NonNullable<Tour['no_show_review']>;
}) {
    if (review.state === 'upcoming' || review.state === 'due')
        return null;
    const message = review.state === 'backlog' ? 'This tour is over seven days old. Automatic no-show processing is held. Check attendance and record the actual outcome below.'
        : review.state === 'needs_timezone' ? 'Set the property timezone before automatic no-show processing. You can still record a verified outcome below.'
            : review.state === 'ambiguous_time' ? 'The scheduled time is ambiguous because of a clock change. Verify attendance and record the actual outcome below.'
                : review.state === 'needs_lead' ? 'A linked prospect is required before this tour can be processed.'
                    : review.state === 'backoff' ? `Automatic processing was deferred after attempt ${review.attempts} of 3.${review.nextTryAt ? ` Next attempt no earlier than ${format(parseISO(review.nextTryAt), 'MMM d, h:mm a')}.` : ''}`
                        : review.errorCode === 'delivery_review_required' ? 'Review the earlier calendar or message delivery before recording this outcome.'
                            : 'Automatic processing stopped after repeated failures. Check the follow-up setup, then record the verified outcome below.';
    return <div role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
    <p className="font-medium">{review.state === 'backoff' ? 'Automatic outcome waiting' : 'Tour needs review'}</p><p>{message}</p>
    <p className="mt-1 text-xs">No-show follow-ups are held when the tour started more than 24 hours ago.</p>
  </div>;
}
function TourCard({ tour, onOutcomeSaved, onScheduleSaved, leadId }: {
    tour: Tour;
    leadId?: string;
    onOutcomeSaved?: (result: SavedTourOutcome) => void;
    onScheduleSaved?: (result: ScheduleResult) => void;
}) {
    const typeConfig = TOUR_TYPE_CONFIG[tour.tour_type];
    const statusConfig = TOUR_STATUS_CONFIG[tour.status];
    const TypeIcon = typeConfig.icon;
    const isPast = Boolean(tour.starts_at) && !isAfter(new Date(tour.starts_at!), new Date());
    const isActive = tour.status === 'scheduled' || tour.status === 'confirmed';
    return (<div className={`bg-card border rounded-xl p-4 ${isPast && !isActive && tour.status !== 'no_show' ? 'opacity-75' : ''}`}>
      <div className="flex items-start justify-between mb-3">
        <div className="flex items-center gap-2">
          <div className={`p-2 rounded-lg ${typeConfig.color}`}>
            <TypeIcon size={16}/>
          </div>
          <div>
            <p className="font-medium text-foreground">
              {typeConfig.label} Tour
            </p>
            <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${statusConfig.color}`}>
              {statusConfig.label}
            </span>
          </div>
        </div>
      </div>

      <div className="space-y-2 text-sm">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Calendar size={14} className="text-slate-400"/>
          {format(parseISO(tour.tour_date), 'EEEE, MMMM d, yyyy')}
        </div>
        <div className="flex items-center gap-2 text-muted-foreground">
          <Clock size={14} className="text-slate-400"/>
          {format(new Date(`2000-01-01T${tour.tour_time}`), 'h:mm a')} · {tour.timezone || 'Timezone needs review'}
        </div>
        {tour.notes && (<p className="text-muted-foreground text-xs mt-2 pt-2 border-t border-border">
            {tour.notes}
          </p>)}
      </div>

      {tour.outcome_notes && !tour.correction && <p className="mt-3 border-t border-border pt-3 text-sm text-card-foreground"><span className="font-medium">Outcome notes: </span>{tour.outcome_notes}</p>}

      {tour.correction && <div className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        <p className="font-medium">Corrected from no-show</p>
        <p>{tour.correction.reason}</p>
        <p className="mt-1 text-xs">{format(parseISO(tour.correction.recordedAt), 'MMM d, yyyy h:mm a')}</p>
        {tour.correction.previousDelivery === 'sent' && <p className="mt-1 text-xs">A no-show message was previously sent. It cannot be recalled.</p>}
        {tour.correction.previousDelivery === 'unknown' && <p className="mt-1 text-xs">We couldn’t confirm an earlier no-show message was sent. Check the message history.</p>}
      </div>}
      {tour.status === 'no_show' && leadId && onOutcomeSaved && <TourOutcomeForm correction leadId={leadId} tourId={tour.id} onSaved={onOutcomeSaved}/>}

      {isActive && tour.no_show_review && <TourNoShowReview review={tour.no_show_review}/>}

      {isActive && leadId && onOutcomeSaved && <TourOutcomeForm leadId={leadId} tourId={tour.id} onSaved={onOutcomeSaved}/>}

      {tour.schedule_change && <div className="mt-3 rounded-lg bg-muted p-3 text-sm text-card-foreground">
        <p className="font-medium">{tour.schedule_change.action === 'cancel' ? 'Cancellation recorded' : 'Schedule updated'}</p>
        <p>{tour.schedule_change.reason}</p>
        <p className="mt-1 text-xs">{tour.schedule_change.delivery === 'review' ? 'Delivery needs review. Check the connected calendar and message history.' : tour.schedule_change.delivery === 'pending' ? 'Calendar or prospect updates are pending.' : tour.schedule_change.delivery === 'not_sent' ? 'Some updates were not sent. Review the tour change delivery history.' : tour.schedule_change.delivery === 'complete' ? 'Queued updates were confirmed.' : 'No external updates were queued.'}</p>
      </div>}
      {isActive && leadId && onScheduleSaved && <TourScheduleForm key={`${tour.id}/${tour.schedule_version}`} leadId={leadId} tour={tour} onSaved={onScheduleSaved}/>}

    </div>);
}
function LeadDetailDrawer({ lead, onClose, onStatusChange, onOutcomeStatusSaved, controller, propertyId }: {
    lead: Lead | null;
    onClose: () => void;
    onStatusChange: (leadId: string, status: Lead['status']) => void;
    onOutcomeStatusSaved: (leadId: string, status: Lead['status']) => void;
    propertyId: string;
    controller: LeadRecordController;
}) {
    const {currentProperty}=usePropertyContext();
    const model=currentProperty.model?.transaction;
    const [workflow, setWorkflow] = useState<Workflow | null>(null);
    const [workflowBusy, setWorkflowBusy] = useState(false), [workflowError, setWorkflowError] = useState(''), [workflowLoading, setWorkflowLoading] = useState(true);
    const workflowActionIdentity = useRef<{
        key: string;
        id: string;
    } | null>(null);
    const workflowRequest = useRef<AbortController | null>(null), workflowRevision = useRef(0);
    const [tours, setTours] = useState<Tour[]>([]);
    const [outcomeNotice, setOutcomeNotice] = useState<string | null>(null);
    const [toursError, setToursError] = useState<string | null>(null);
    const [toursLoading, setToursLoading] = useState(true);
    const [activeTab, setActiveTab] = useState<'details' | 'tours' | 'conversations' | 'activity' | 'automation'>(()=>lead && new URLSearchParams(window.location.search).get('lead')===lead.id && new URLSearchParams(window.location.search).get('tab')==='tours'?'tours':'details');
    const [showSendMessage, setShowSendMessage] = useState(false);
    const [showScheduleTour, setShowScheduleTour] = useState(false);
    const [bookingContext, setBookingContext] = useState<import('@/utils/services/console-tour-booking').BookingContext | null>(null);
    const [showEditLead, setShowEditLead] = useState(false);
    const leadId = lead?.id;
    const tourReadRequest = useRef<AbortController | null>(null);
    const fetchTours = useCallback(async () => {
        if (!leadId)
            return;
        tourReadRequest.current?.abort();
        const controller = new AbortController();
        tourReadRequest.current = controller;
        setToursLoading(true);
        setToursError(null);
        setBookingContext(null);
        try {
            const response = await fetch(`/api/leads/${leadId}/tours`, { signal: controller.signal });
            if (!response.ok)
                throw new Error('Tour records could not be loaded.');
            const data = await response.json();
            if (!controller.signal.aborted) {
                setTours(data.tours || []);
                setBookingContext(data.bookingContext ?? null);
            }
        }
        catch {
            if (!controller.signal.aborted)
                setToursError('Tour records could not be loaded. Please retry.');
        }
        finally {
            if (!controller.signal.aborted)
                setToursLoading(false);
        }
    }, [leadId]);
    // Independent drawer reads must not start another tour load after editing begins.
    useEffect(() => {
        if (!leadId)
            return;
        const revision = ++workflowRevision.current;
        workflowActionIdentity.current = null;
        const controller = new AbortController();
        const read = async (url: string, receive: (data: Record<string, unknown>) => void) => {
            try {
                const response = await fetch(url, { signal: controller.signal });
                if (!response.ok) {
                    if (url.endsWith('/workflow'))
                        throw new Error('Workflow could not be loaded');
                    return;
                }
                const data = await response.json();
                if (!controller.signal.aborted)
                    receive(data);
            }
            catch (error) {
                if (!controller.signal.aborted) {
                    console.error('Lead detail could not be loaded:', error);
                    if (url.endsWith('/workflow'))
                        setWorkflowError('Workflow could not be loaded. Refresh to try again.');
                }
            }
            finally {
                if (!controller.signal.aborted && url.endsWith('/workflow') && workflowRevision.current === revision)
                    setWorkflowLoading(false);
            }
        };
        const timer = window.setTimeout(() => void Promise.all([
            fetchTours(),
            read(`/api/leads/${leadId}/workflow`, data => {
                if (workflowRevision.current === revision)
                    setWorkflow(data.workflow as Workflow | null);
            }),
        ]), 0);
        return () => { window.clearTimeout(timer); controller.abort(); tourReadRequest.current?.abort(); workflowRequest.current?.abort(); };
    }, [leadId, propertyId, fetchTours]);
    const handleOutcomeSaved = (result: SavedTourOutcome) => {
        if (!lead)
            return;
        tourReadRequest.current?.abort();
        setToursLoading(false);
        setTours(previous => previous.map(tour => tour.id === result.tour.id ? { ...tour, status: result.tour.status, outcome_notes: result.tour.outcome_notes, correction: result.tour.correction } : tour));
        const followup = result.followup === 'configured' ? 'Configured follow-ups are queued; delivery is not yet confirmed.'
            : result.followup === 'not_configured' ? 'No follow-up workflow is configured for this outcome.'
                : result.followup === 'legacy' ? 'This outcome was already recorded; no follow-up was restarted.'
                    : 'Follow-ups were held because the tour timing or current lead state is not eligible.';
        setOutcomeNotice(`${result.correction ? 'No-show corrected to completed. Queued no-show follow-ups were stopped.' : 'Tour outcome saved.'} ${followup}`);
        if (result.leadStatus && result.leadStatus in STATUS_CONFIG)
            onOutcomeStatusSaved(lead.id, result.leadStatus as Lead['status']);
    };
    const handleScheduleSaved = (result: ScheduleResult) => {
        if (!lead || !result.tour)
            return;
        setTours(previous => previous.map(tour => tour.id === result.tour!.id ? { ...tour, ...result.tour!, status: result.tour!.status as Tour['status'], notes: result.tour!.notes || undefined } : tour));
        setOutcomeNotice(`Tour ${result.tour.status === 'cancelled' ? 'cancelled' : 'rescheduled'}. ${result.queued ? 'Calendar or prospect updates are queued; delivery is pending.' : 'No external updates were queued.'}`);
        if (result.leadStatus && result.leadStatus in STATUS_CONFIG)
            onOutcomeStatusSaved(lead.id, result.leadStatus as Lead['status']);
        void fetchTours();
    };
    const refreshWorkflow = useCallback(async () => {
        if (!leadId)
            return;
        workflowActionIdentity.current = null;
        workflowRequest.current?.abort();
        const controller = new AbortController();
        workflowRequest.current = controller;
        ++workflowRevision.current;
        try {
            const response = await fetch(`/api/leads/${leadId}/workflow`, { signal: controller.signal });
            const data = await response.json();
            if (!response.ok)
                throw new Error(data.error || 'Workflow could not be loaded');
            if (!controller.signal.aborted) {
                setWorkflow(data.workflow);
                setWorkflowError('');
                setWorkflowLoading(false);
            }
        }
        catch (e) {
            if (!controller.signal.aborted)
                setWorkflowError(e instanceof Error ? e.message : 'Workflow could not be loaded');
        }
    },[leadId]);
    const handleWorkflowAction = async (action: 'pause' | 'resume' | 'stop') => {
        if (!leadId || !workflow || workflowBusy)
            return;
        workflowRequest.current?.abort();
        const controller = new AbortController();
        workflowRequest.current = controller;
        ++workflowRevision.current;
        setWorkflowBusy(true);
        setWorkflowError('');
        const key = `${workflow.id}/${action}`;
        if (workflowActionIdentity.current?.key !== key)
            workflowActionIdentity.current = { key, id: crypto.randomUUID() };
        try {
            const response = await fetch(`/api/leads/${leadId}/workflow`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, workflowId: workflow.id, requestId: workflowActionIdentity.current.id }), signal: controller.signal });
            const data = await response.json();
            if (!response.ok)
                throw new Error(data.error || 'Workflow change was not confirmed');
            if (!controller.signal.aborted) {
                workflowActionIdentity.current = null;
                setWorkflow(current => current ? { ...current, ...data.workflow, ...(current.action_visibility ? { action_visibility: { ...current.action_visibility, counts: { ...current.action_visibility.counts, paused: data.workflow.status === 'paused' ? 1 : 0 } } } : {}) } : current);
                setWorkflowBusy(false);
            }
        }
        catch (e) {
            if (!controller.signal.aborted) {
                setWorkflowError(e instanceof Error && !(e instanceof TypeError) ? e.message : 'The change is unconfirmed. Retry the same action safely.');
                setWorkflowBusy(false);
            }
        }
    };
    useEffect(() => {
        if (!controller.notice) return
        // A saved decision can change enrollment. Coalesce notices on the same turn.
        const timer = window.setTimeout(() => void refreshWorkflow(), 0)
        return () => window.clearTimeout(timer)
    }, [controller.notice,refreshWorkflow]);
    if (!lead)
        return null;
    return (<>
      <div className="fixed inset-0 bg-black/20 backdrop-blur-sm z-40" onClick={onClose}/>
      <div role="dialog" aria-label="Lead details" className="fixed right-0 top-0 h-full w-full max-w-lg bg-card shadow-2xl z-50 overflow-y-auto animate-in slide-in-from-right duration-300">
        <div className="sticky top-0 bg-card border-b border-border px-6 py-4 flex items-center justify-between z-10">
          <h2 className="text-lg font-semibold text-foreground">Lead details</h2>
          <div className="flex items-center gap-2">
            <button disabled={controller.busy || !!controller.pending || !controller.canManage} onClick={() => setShowEditLead(true)} className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-accent-foreground bg-accent rounded-lg hover:bg-accent transition-colors">
              <Settings size={16}/>
              Edit
            </button>
            <button onClick={onClose} aria-label="Close lead details" className="p-2 hover:bg-secondary rounded-lg transition-colors">
              <X size={20} className="text-muted-foreground"/>
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-6 space-y-6">
          {/* Lead Header */}
          <div className="flex items-start gap-4">
            <div className="h-16 w-16 rounded-2xl bg-primary flex items-center justify-center text-white font-bold text-xl shadow-sm">
              {lead.first_name[0]}{lead.last_name[0]}
            </div>
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <h3 className="break-words text-xl font-semibold text-foreground">
                  {lead.first_name} {lead.last_name}
                </h3>
                <ScoreBadge score={lead.score} bucket={lead.score_bucket}/>
              </div>
              <p className="text-muted-foreground">{label(lead.source)}</p>
              <div className="mt-2">
                <StatusBadge status={lead.status}/>
              </div>
            </div>
          </div>

          <LeadRecordRecovery controller={controller}/>
          {/* Tabs */}
          <div className="flex overflow-x-auto gap-1 p-1 bg-secondary rounded-lg">
            {(['details', 'tours', 'conversations', 'activity', 'automation'] as const).map(tab => (<button key={tab} onClick={() => setActiveTab(tab)} className={`flex-1 shrink-0 whitespace-nowrap px-3 py-2 text-sm font-medium rounded-md transition-all ${activeTab === tab
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'}`}>
                {tab.charAt(0).toUpperCase() + tab.slice(1)}
                {tab === 'tours' && tours.filter(t => t.status === 'scheduled' || t.status === 'confirmed').length > 0 && (<span className="ml-1.5 inline-flex items-center justify-center h-5 w-5 text-xs font-bold bg-purple-100 text-purple-700 rounded-full">
                    {tours.filter(t => t.status === 'scheduled' || t.status === 'confirmed').length}
                  </span>)}
              </button>))}
          </div>

          {activeTab === 'details' && (<>
              {/* Contact Info */}
              <div className="bg-muted rounded-xl p-4 space-y-3">
                <h4 className="text-sm font-medium text-card-foreground mb-3">Contact information</h4>
                
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 bg-card rounded-lg flex items-center justify-center shadow-sm">
                    <Mail size={16} className="text-muted-foreground"/>
                  </div>
                  <div>
                    <p className="text-xs text-slate-400">Email</p>
                    {lead.email ? (<a href={`mailto:${lead.email}`} className="text-sm font-medium text-foreground hover:text-primary">
                        {lead.email}
                      </a>) : (<span className="text-sm text-slate-400">Not provided</span>)}
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 bg-card rounded-lg flex items-center justify-center shadow-sm">
                    <Phone size={16} className="text-muted-foreground"/>
                  </div>
                  <div>
                    <p className="text-xs text-slate-400">Phone</p>
                    {lead.phone ? (<a href={`tel:${lead.phone}`} className="text-sm font-medium text-foreground hover:text-primary">
                        {lead.phone}
                      </a>) : (<span className="text-sm text-slate-400">Not provided</span>)}
                  </div>
                </div>

                {lead.bedrooms && (<div className="flex items-center gap-3">
                    <div className="h-9 w-9 bg-card rounded-lg flex items-center justify-center shadow-sm">
                      <BedDouble size={16} className="text-muted-foreground"/>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">Looking for</p>
                      <p className="text-sm font-medium text-foreground">{lead.bedrooms}</p>
                    </div>
                  </div>)}

                {lead.move_in_date && (<div className="flex items-center gap-3">
                    <div className="h-9 w-9 bg-card rounded-lg flex items-center justify-center shadow-sm">
                      <Calendar size={16} className="text-muted-foreground"/>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">Move-in Date</p>
                      <p className="text-sm font-medium text-foreground">
                        {format(new Date(lead.move_in_date), 'MMM d, yyyy')}
                      </p>
                    </div>
                  </div>)}

                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 bg-card rounded-lg flex items-center justify-center shadow-sm">
                    <Clock size={16} className="text-muted-foreground"/>
                  </div>
                  <div>
                    <p className="text-xs text-slate-400">Created</p>
                    <p className="text-sm font-medium text-foreground">
                      {format(new Date(lead.created_at), 'MMM d, yyyy \'at\' h:mm a')}
                    </p>
                  </div>
                </div>
              </div>

              {lead.notes && (<div className="bg-muted rounded-xl p-4">
                  <div className="flex items-center gap-2 mb-2">
                    <FileText size={16} className="text-muted-foreground"/>
                    <h4 className="text-sm font-medium text-card-foreground">Notes</h4>
                  </div>
                  <p className="text-sm text-muted-foreground">{lead.notes}</p>
                </div>)}

              {/* Status Update */}
              <div>
                <h4 className="text-sm font-medium text-card-foreground mb-3">Update status</h4>
                <div className="grid grid-cols-2 gap-2">
                  {Object.entries(STATUS_CONFIG).filter(([key])=>key!=='leased'||model==='rental'||model==='commercial_lease').map(([key, config]) => {
                const Icon = config.icon;
                const isActive = lead.status === key;
                return (<button key={key} disabled={controller.busy || !!controller.pending || !controller.canManage} onClick={() => onStatusChange(lead.id, key as Lead['status'])} className={`${key==='lost'?'col-span-2 mt-2 justify-center':''} flex items-center gap-2 px-3 py-2.5 rounded-lg border text-sm font-medium transition-all ${isActive
                        ? config.color + ' ring-2 ring-offset-2 ring-indigo-500'
                        : 'border-border text-muted-foreground hover:bg-muted'}`}>
                        <Icon size={16}/>
                        {key==='lost'?isActive?'Closed as lost':'Close as lost':leadStage(key,model)}
                      </button>);
            })}
                </div>
              </div>

              {reportOutcomeScope(currentProperty.model) === 'for_sale' && (
                <div className="space-y-2 text-sm">
                  <h4 className="font-medium">Sales outcomes</h4>
                  <p className="text-muted-foreground">Use the signed contract or closing record to confirm the date. Sales outcomes are separate from lead status.</p>
                  {controller.canManage
                    ? <a className="console-action" href={inquiryOutcomesHref(propertyId, lead.id)}>Record a contract or closing</a>
                    : <a className="underline" href={inquiryOutcomesHref(propertyId)}>View inquiry outcomes</a>}
                </div>
              )}

              {/* Quick Actions */}
              <div>
                <h4 className="text-sm font-medium text-card-foreground mb-3">Quick actions</h4>
                <div className="space-y-2">
                  <button onClick={() => setShowSendMessage(true)} disabled={!lead.email && !lead.phone} className="flex items-center gap-3 w-full px-4 py-3 bg-primary text-primary-foreground rounded-lg hover:brightness-95 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-sm">
                    <Send size={18}/>
                    <span className="font-medium">Send message</span>
                  </button>
                  {lead.phone && (<a href={`tel:${lead.phone}`} className="flex items-center gap-3 w-full px-4 py-3 bg-emerald-50 text-emerald-700 rounded-lg hover:bg-emerald-100 transition-colors">
                      <Phone size={18}/>
                      <span className="font-medium">Call lead</span>
                    </a>)}
                  <button disabled={toursLoading || !bookingContext} onClick={() => setShowScheduleTour(true)} className="flex items-center gap-3 w-full px-4 py-3 bg-purple-50 text-purple-700 rounded-lg hover:bg-purple-100 transition-colors">
                    <Calendar size={18}/>
                    <span className="font-medium">Schedule tour</span>
                  </button>
                </div>
              </div>

              {/* Upcoming Tours Preview */}
              {tours.filter(t => t.status === 'scheduled' || t.status === 'confirmed').length > 0 && (<div className="bg-purple-50 rounded-xl p-4">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-sm font-medium text-purple-900 flex items-center gap-2">
                      <Calendar size={16}/>
                      Upcoming tours
                    </h4>
                    <button onClick={() => setActiveTab('tours')} className="text-xs text-purple-600 hover:text-purple-700 font-medium">
                      View all →
                    </button>
                  </div>
                  <div className="space-y-2">
                    {tours
                    .filter(t => t.status === 'scheduled' || t.status === 'confirmed')
                    .slice(0, 2)
                    .map(tour => (<div key={tour.id} className="bg-card rounded-lg px-3 py-2 flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <div className={`p-1.5 rounded ${TOUR_TYPE_CONFIG[tour.tour_type].color}`}>
                              {(() => {
                        const Icon = TOUR_TYPE_CONFIG[tour.tour_type].icon;
                        return <Icon size={12}/>;
                    })()}
                            </div>
                            <div>
                              <p className="text-sm font-medium text-foreground">
                                {format(parseISO(tour.tour_date), 'MMM d')}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {format(new Date(`2000-01-01T${tour.tour_time}`), 'h:mm a')}
                              </p>
                            </div>
                          </div>
                          <span className={`text-xs px-2 py-0.5 rounded ${TOUR_STATUS_CONFIG[tour.status].color}`}>
                            {TOUR_STATUS_CONFIG[tour.status].label}
                          </span>
                        </div>))}
                  </div>
                </div>)}
            </>)}

          {activeTab === 'tours' && (<div className="space-y-4">
              <TourReminderHistory key={lead.id} leadId={lead.id}/>
              <TourScheduleDeliveryHistory key={`schedule-${lead.id}`} leadId={lead.id} onSaved={() => void fetchTours()}/>
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-medium text-card-foreground">Scheduled tours</h4>
                <button disabled={toursLoading || !bookingContext} onClick={() => setShowScheduleTour(true)} className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-600 text-white text-xs font-medium rounded-lg hover:bg-purple-700 transition-colors">
                  <Plus size={14}/>
                  New tour
                </button>
              </div>

              {outcomeNotice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{outcomeNotice}</p>}
              {toursError ? <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{toursError} <button type="button" onClick={fetchTours} className="underline">Retry tours</button></div>
                : toursLoading ? <p role="status" className="text-sm text-muted-foreground">Loading tour records…</p>
                    : tours.length === 0 ? (<div className="bg-muted rounded-xl p-6 text-center">
                  <Calendar className="mx-auto text-slate-300 mb-3" size={32}/>
                  <p className="text-sm text-muted-foreground font-medium mb-1">No tours scheduled</p>
                  <p className="text-xs text-muted-foreground mb-4">
                    Schedule a tour to help this lead find their perfect home.
                  </p>
                  <button disabled={toursLoading || !bookingContext} onClick={() => setShowScheduleTour(true)} className="inline-flex items-center gap-1.5 px-4 py-2 bg-purple-600 text-white text-sm font-medium rounded-lg hover:bg-purple-700 transition-colors">
                    <Calendar size={16}/>
                    Schedule tour
                  </button>
                </div>) : (<div className="space-y-3">
                  {/* Active Tours */}
                  {tours.filter(t => t.status === 'scheduled' || t.status === 'confirmed').length > 0 && (<div>
                      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">Active tours</p>
                      <div className="space-y-2">
                        {tours
                                .filter(t => t.status === 'scheduled' || t.status === 'confirmed')
                                .map(tour => (<TourCard key={tour.id} tour={tour} leadId={lead.id} onOutcomeSaved={handleOutcomeSaved} onScheduleSaved={handleScheduleSaved}/>))}
                      </div>
                    </div>)}

                  {/* Past Tours */}
                  {tours.filter(t => t.status === 'completed' || t.status === 'cancelled' || t.status === 'no_show').length > 0 && (<div>
                      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2 mt-4">Past tours</p>
                      <div className="space-y-2">
                        {tours
                                .filter(t => t.status === 'completed' || t.status === 'cancelled' || t.status === 'no_show')
                                .map(tour => (<TourCard key={tour.id} tour={tour} leadId={lead.id} onOutcomeSaved={handleOutcomeSaved}/>))}
                      </div>
                    </div>)}
                </div>)}
            </div>)}

          {activeTab === 'conversations' && <LumaConversationInbox key={lead.id} propertyId={propertyId} leadId={lead.id}/>}

          {activeTab === 'activity' && (<div>
              <LeadRecordHistory leadId={lead.id} controller={controller}/>
              <h4 className="text-sm font-medium text-card-foreground mb-3">Activity timeline</h4>
              <ActivityTimeline key={`${propertyId}:${lead.id}`} propertyId={propertyId} leadId={lead.id}/>
            </div>)}

          {activeTab === 'automation' && (<div>
              <LeadFollowupControls lead={lead} controller={controller}/>
              <h4 className="text-sm font-medium text-card-foreground mb-3">Workflow automation</h4>
              {workflowLoading ? <p className="text-sm text-muted-foreground">Loading workflow…</p> : (workflow || !workflowError) && <WorkflowStatus workflow={workflow} onAction={handleWorkflowAction} busy={workflowBusy}/>}
              {workflowError && <p role="alert" className="mt-2 text-sm text-red-700">{workflowError} <button className="underline" onClick={() => void refreshWorkflow()} aria-label="Refresh workflow">Refresh</button></p>}
              <WorkflowDeliveryHistory key={lead.id} leadId={lead.id} onSaved={() => void refreshWorkflow()}/>
            </div>)}
        </div>
      </div>

      {/* Send Message Modal */}
      {showSendMessage && (<SendMessageModal isOpen={showSendMessage} onClose={() => setShowSendMessage(false)} lead={lead} propertyId={propertyId} onSent={() => setActiveTab('conversations')}/>)}

      {/* Tour Schedule Modal */}
      {/*
                    TourScheduleModal uses a narrower Lead shape where optional contact fields are
                    undefined (not null). Adapt here to keep types strict and avoid null mismatch.
                  */}
      {(() => {
            const tourLead: TourLead = {
                id: lead.id,
                first_name: lead.first_name,
                last_name: lead.last_name,
                email: lead.email || undefined,
                phone: lead.phone || undefined,
                property_id: lead.property_id
            };
            return (<>{showScheduleTour && <TourScheduleModal key={lead.id} context={bookingContext} onClose={() => {
                        setShowScheduleTour(false);
                    }} lead={tourLead} onScheduled={result => {
                        void fetchTours();
                        if (result.leadStatus && result.leadStatus in STATUS_CONFIG)
                            onOutcomeStatusSaved(lead.id, result.leadStatus as Lead['status']);
                    }}/>}</>);
        })()}

      {/* Edit Lead Modal */}
      {showEditLead && (<LeadRecordEditor controller={controller} onClose={() => setShowEditLead(false)} lead={lead} onSaved={() => { }}/>)}
    </>);
}
export default function LeadsPage() {
    const { currentProperty } = usePropertyContext();
    return <LeadsWorkspace key={currentProperty?.id || 'loading'}/>;
}
function LeadsWorkspace() {
    const { currentProperty } = usePropertyContext();
    const leadRequest = useRef<AbortController | null>(null);
    const [data, setData] = useState<LeadsResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    // Filters
    const [search, setSearch] = useState('');
    const newQueue=typeof window!=='undefined'&&new URLSearchParams(window.location.search).get('queue')==='new';
    const [statusFilter, setStatusFilter] = useState<string>(newQueue?'new':'all');
    const [sourceFilter, setSourceFilter] = useState<string>('all');
    const [createdFrom, setCreatedFrom] = useState('');
    const [createdThrough, setCreatedThrough] = useState('');
    const [exporting, setExporting] = useState(false);
    const [exportError, setExportError] = useState('');
    const exportingRequest = useRef<AbortController | null>(null);
    const [page, setPage] = useState(1);
    const [order,setOrder]=useState(newQueue?'oldest':'newest');
    const [filtersOpen,setFiltersOpen]=useState(false);
    const [review,setReview]=useState(false);
    const model=currentProperty.model?.transaction;
    const [leadError,setLeadError]=useState('');
    // Selected lead for drawer
    const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
    // Create lead modal
    const [showCreateModal, setShowCreateModal] = useState(false);
    // Bulk CRM sync
    const [selectedLeads, setSelectedLeads] = useState<Set<string>>(new Set());
    const [syncingToCRM, setSyncingToCRM] = useState(false);
    const [syncError, setSyncError] = useState<string | null>(null);
    const [syncResult, setSyncResult] = useState<Awaited<ReturnType<typeof syncLeadBatch>> | null>(null);
    const syncBusy = useRef(false);
    const listQuery = new URLSearchParams({
                propertyId: currentProperty.id,
                page: page.toString(),
                limit: '25',
                sortBy: order==='updated'?'updated_at':'created_at',
                sortOrder: order==='oldest'?'asc':'desc',
                ...(statusFilter !== 'all' && { status: statusFilter }),
                ...(sourceFilter !== 'all' && { source: sourceFilter }),
                ...(search && { search }),
                ...(createdFrom && { createdFrom }),
                ...(createdThrough && { createdThrough }),
    }).toString();
    useEffect(() => () => exportingRequest.current?.abort(), []);
    const fetchLeads = useCallback(async () => {
        if (!currentProperty.id)
            return;
        leadRequest.current?.abort();
        const controller = new AbortController();
        leadRequest.current = controller;
        setLoading(true);
        setError(null);
        try {
            if (createdFrom && createdThrough && createdFrom > createdThrough) throw new Error('Choose an end date on or after the start date.');
            const params = listQuery;
            const response = await fetch(`/api/leads?${params}`, { signal: controller.signal });
            if (!response.ok) {
                const errBody = await response.json().catch(() => ({}));
                throw new Error(errBody?.error || `Failed to fetch leads (${response.status})`);
            }
            const result = await response.json();
            if (!controller.signal.aborted) {
                if (result.propertyId && result.propertyId!==currentProperty.id) throw new Error('Community changed. Reload leads.');
                const available=pageAfterRefresh(page,result.pagination.totalPages);
                if(available!==page){setPage(available);setSelectedLeads(new Set());setReview(false);return}
                setData(result);
                setSelectedLeads(existing=>new Set(pageSelection<Lead>(result.leads,existing).visible.map(lead=>lead.id)));
            }
        }
        catch (err) {
            if (controller.signal.aborted)
                return;
            console.error('Error fetching leads:', err);
            setError(err instanceof Error ? err.message : 'Failed to load leads');
        }
        finally {
            if (!controller.signal.aborted)
                setLoading(false);
        }
    }, [currentProperty.id, page, listQuery, createdFrom, createdThrough]);
    useEffect(() => {
        const timer = window.setTimeout(() => void fetchLeads(), search ? 220 : 0)
        return () => { window.clearTimeout(timer); leadRequest.current?.abort() };
    }, [fetchLeads,search]);
    useEffect(()=>{const id=new URL(window.location.href).searchParams.get('lead');if(!currentProperty.id||!id||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))return;const controller=new AbortController();void(async()=>{try{const response=await fetch('/api/leads?'+new URLSearchParams({propertyId:currentProperty.id,kind:'lead',id}),{cache:'no-store',signal:controller.signal});const result=await response.json();if(!response.ok||!result.lead||result.lead.property_id!==currentProperty.id)throw new Error('The selected lead is unavailable in this property.');if(!controller.signal.aborted)setSelectedLead(result.lead)}catch(error){if(!controller.signal.aborted)setLeadError(error instanceof Error?error.message:'The selected lead could not be loaded.')}})();return()=>controller.abort()},[currentProperty.id]);
    const applyLead = useCallback((updated: Lead) => {
        setSelectedLead(previous => previous?.id === updated.id ? updated : previous);
        setData(previous => previous ? { ...previous, leads: previous.leads.map(item => item.id === updated.id ? updated : item) } : previous);
        void fetchLeads();
    }, [fetchLeads]);
    const recordController = useLeadRecords(currentProperty?.id || '', applyLead);
    const handleStatusChange = async (leadId: string, newStatus: Lead['status']) => {
        const shown = selectedLead?.id === leadId ? selectedLead : data?.leads.find(item => item.id === leadId);
        if (!shown)
            return;
        await recordController.execute({ operation: 'status', leadId, revision: shown.record_revision, status: newStatus, reason: '' });
    };
    const refreshCurrentLead = async (leadId: string) => {
        // Tour operations own their mutation; read the resulting revision instead of posting another status.
        try {
            const result = await recordController.read({ kind: 'lead', id: leadId });
            if (result.lead)
                applyLead(result.lead);
        }
        catch {
            setError('The tour change was saved, but current lead details could not be refreshed. Refresh before editing this lead.');
        }
    };
    const totalLeads = data?.pagination.total || 0;
    const statusSummary = data?.statusSummary || {};
    const rows=loading||error?[]:data?.leads||[];
    const {visible,checked,mixed}=pageSelection(rows,selectedLeads);
    const handleBulkSyncToCRM = async (destination:Awaited<ReturnType<typeof readDestination>>) => {
        if (!currentProperty?.id || !review || !visible.length || visible.length!==selectedLeads.size || syncBusy.current || !recordController.canManage) return;
        syncBusy.current = true;
        setSyncingToCRM(true);
        setSyncError(null);
        setSyncResult(null);
        try {
            const request = leadRequest.current;
            const result = await syncLeadBatch(currentProperty.id, visible.map(lead=>lead.id),async()=>{
              const actual=await readDestination(currentProperty.id,request?.signal);
              if(request?.signal.aborted || request!==leadRequest.current || actual.id!==destination.id || actual.revision!==destination.revision || actual.platform!==destination.platform) throw new Error('CRM destination or lead list changed. Close this review and check your selection again.');
            });
            setReview(false);
            setSyncResult(result);
            setSelectedLeads(new Set());
        } catch (err) {
            setSyncError(err instanceof Error ? err.message : 'CRM sync could not be confirmed. Try again to check the same request.');
        } finally {
            syncBusy.current = false;
            setSyncingToCRM(false);
        }
    };
    const toggleLeadSelection = (leadId: string) => {
        const newSelected = new Set(selectedLeads);
        if (newSelected.has(leadId)) {
            newSelected.delete(leadId);
        }
        else {
            newSelected.add(leadId);
        }
        setSelectedLeads(newSelected);
    };
    async function exportLeads() {
        if (exportingRequest.current || !data?.hash || !data.canManage || !recordController.actor || !totalLeads) return;
        const request = new AbortController();
        exportingRequest.current=request;
        setExporting(true);
        setExportError('');
        try {
            const leads = await loadExportRows(new URLSearchParams(listQuery),data.hash,totalLeads,recordController.actor,request.signal);
            if (request.signal.aborted) return;
            const url=URL.createObjectURL(new Blob([leadCsv(leads,model)],{type:'text/csv;charset=utf-8'}));
            const link=document.createElement('a');
            link.download='leads-'+new Date().toISOString().slice(0,10)+'.csv';
            link.href=url;
            link.click();
            window.setTimeout(()=>URL.revokeObjectURL(url),1000);
        } catch (error) {
            if(!request.signal.aborted) setExportError(error instanceof Error ? error.message : 'Export failed. Try again.');
        } finally {
            if (request === exportingRequest.current) { exportingRequest.current=null; setExporting(false); }
        }
    }
    const resetScope=(nextPage=1)=>{
        exportingRequest.current?.abort();setExportError('');
        setLoading(true);setSelectedLeads(new Set());setReview(false);setSyncError(null);setSyncResult(null);setPage(nextPage);
    }
    const filtered=!!createdFrom||!!createdThrough||!!search||sourceFilter!=='all'||statusFilter!=='all';
    const unsynced=rows.filter(l=>!l.external_crm_id||['pending','retrying','failed','dead_lettered'].includes(l.crm_sync_status||''));
    const canManage=recordController.canManage&&!recordController.busy&&!recordController.pending&&!syncingToCRM;
    const filterCount=Number(!!createdFrom||!!createdThrough)+Number(statusFilter!=='all')+Number(sourceFilter!=='all')+Number(order!=='newest');
    return <div className="space-y-3 sm:space-y-4">
      {!selectedLead&&!showCreateModal&&<LeadRecordRecovery controller={recordController}/>}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-xl font-bold sm:text-2xl">Leads<span className="hidden sm:inline">{model==='for_sale'?' and appointments':' and tours'}</span></h1><p className="hidden text-sm text-muted-foreground sm:block">{currentProperty.name}</p></div>
        <div className="flex flex-wrap gap-2">
          {canManage && data?.canManage && <button className="console-action" disabled={exporting||!rows.length||!data.hash} onClick={()=>void exportLeads()}>{exporting?'Exporting…':'Export CSV ('+totalLeads+')'}</button>}
          <button aria-label="Refresh leads" disabled={loading||syncingToCRM} className="console-action" onClick={()=>void fetchLeads()}><RefreshCw size={16}/><span className="hidden sm:inline">Refresh</span></button>
          <button disabled={!canManage} onClick={()=>setShowCreateModal(true)} className="console-action console-action-primary"><Plus size={16}/>Add lead</button>
        </div>
      </header>
      {exportError&&<p role="alert">{exportError}</p>}
      {(data?.crmState==='missing'||data?.crmState==='incomplete')&&<p className="text-sm text-muted-foreground">
        {data.crmState==='missing'?'No CRM connected.':'CRM setup is incomplete.'} Leads stay in the console. {recordController.canManage&&<a className="underline" href="/dashboard/settings/crm">Review CRM settings</a>}
      </p>}
      {leadError&&<p role="alert">{leadError}</p>}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <input aria-label="Search leads" maxLength={200} type="search" placeholder="Name, email or phone" className="min-w-0 rounded-lg border border-border bg-card px-3 py-2" value={search} onChange={e=>{setSearch(e.target.value);resetScope()}}/>
        <button type="button" className="min-h-11 rounded-lg border border-border px-3 text-sm font-medium sm:hidden" aria-expanded={filtersOpen} aria-controls="lead-filters" onClick={()=>setFiltersOpen(open=>!open)}>Filters{filterCount?' ('+filterCount+')':''}</button>
        <div id="lead-filters" className={(filtersOpen?'grid':'hidden')+' col-span-2 gap-3 rounded-lg border border-border bg-card p-3 sm:contents'}>
        <select aria-label="Source" value={sourceFilter} className="max-w-full rounded-lg border border-border bg-card p-2 text-sm" onChange={e=>{setSourceFilter(e.target.value);resetScope()}}>
          <option value="all">All sources</option>{data?.filters.sources.map(source=><option key={source} value={source}>{source}</option>)}
        </select>
        <select aria-label="Lead order" className="rounded-lg border border-border bg-card p-2 text-sm" value={order} onChange={e=>{setOrder(e.target.value);resetScope()}}>
          <option value="newest">Newest inquiries</option><option value="oldest">Oldest inquiries</option><option value="updated">Recently edited</option>
        </select>
        <div className="flex flex-wrap items-center gap-3 text-sm sm:col-span-3">
          <label>Created from <input type="date" className="rounded-lg border border-border bg-card p-2" value={createdFrom} max={createdThrough||'2100-12-31'} onChange={e=>{setCreatedFrom(e.target.value);resetScope()}}/></label>
          <label>Through <input type="date" className="rounded-lg border border-border bg-card p-2" value={createdThrough} min={createdFrom||'1900-01-01'} onChange={e=>{setCreatedThrough(e.target.value);resetScope()}}/></label>
          <span className="text-xs text-muted-foreground">Inclusive · UTC</span>
        </div>
      {data&&!error&&<div className="flex flex-wrap items-center gap-2 sm:col-span-3" role="group" aria-label="Community totals by stage">
        {Object.keys(STATUS_CONFIG).filter(key=>key!=='leased'||model==='rental'||model==='commercial_lease'||statusSummary[key]).map(key=><button key={key} aria-pressed={statusFilter===key} className={(key==='lost'?'sm:ml-auto ':'')+(statusFilter===key?'console-action console-action-primary':'console-action')} onClick={()=>{setStatusFilter(statusFilter===key?'all':key);resetScope()}}>{leadStage(key,model)} <span className="tabular-nums">{statusSummary[key]||0}</span></button>)}
        {(filtered||order!=='newest')&&<button onClick={()=>{setCreatedFrom('');setCreatedThrough('');setSourceFilter('all');setSearch('');setStatusFilter('all');setOrder('newest');resetScope()}} className="px-2 py-2 text-sm underline">Clear filters</button>}
        {(createdFrom||createdThrough||search||sourceFilter!=='all')&&<p className="w-full text-xs text-muted-foreground">Stage totals include all community leads.</p>}
      </div>}
      {reportOutcomeScope(currentProperty.model)==='for_sale'&&<p className="text-sm text-muted-foreground sm:col-span-3">
        <a className="underline" href={inquiryOutcomesHref(currentProperty.id)}>View contracts and closed sales</a> in Inquiry outcomes.
        {recordController.canManage && ' Open a lead to record a verified date.'}
      </p>}
      {rows.length>0&&recordController.canManage&&data?.crmState==='ready'&&<div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 text-sm sm:col-span-3 sm:border-t-0 sm:pt-1">
            {canManage&&<label className="flex items-center gap-2"><input type="checkbox" ref={el=>{if(el)el.indeterminate=mixed}} checked={checked} onChange={()=>setSelectedLeads(new Set(checked?[]:rows.map(l=>l.id)))} className="h-5 w-5"/>Select page</label>}
            {canManage&&unsynced.length>0&&<button className="underline" onClick={()=>setSelectedLeads(new Set(unsynced.map(l=>l.id)))}>Select unsynced on page ({unsynced.length})</button>}
            {recordController.canManage&&<a className="text-sm underline" href="/dashboard/settings/crm#bulk-transfers">Select across pages</a>}
      </div>}
      <button className="min-h-11 rounded-lg border border-border text-sm font-medium sm:hidden" disabled={loading} onClick={()=>setFiltersOpen(false)}>Show {totalLeads} {totalLeads===1?'lead':'leads'}</button>
      </div>
      </div>
      {rows.length>0&&<div className="flex flex-wrap items-center justify-between gap-1 text-sm">
        <span>{totalLeads} {filtered?'matching ':''}{totalLeads===1?'lead':'leads'}{statusFilter!=='all'?' · '+leadStage(statusFilter,model):''}</span>
            {visible.length>0&&data?.crmState==='ready'&&<button className="console-action console-action-primary" disabled={!canManage} onClick={()=>{setSyncError(null);setReview(true)}}>Review CRM sync ({visible.length})</button>}
      </div>}
      {syncResult&&<div role="status" className="rounded-lg border border-border p-3 text-sm"><p>{syncResult.message}</p>{syncResult.issues.map((issue,i)=><p key={i}>{issue}</p>)}</div>}
      {error?<div role="alert" className="rounded-lg border border-border p-5">Lead status unknown. {error} <button className="underline" onClick={()=>void fetchLeads()}>Try again</button></div>
        :loading?<p role="status">Loading leads…</p>
        :!rows.length?<div className="rounded-xl border border-border p-6"><h2 className="font-semibold">{filtered?'No matching leads':'No leads yet'}</h2><p className="text-sm">{filtered?'Clear a filter or change your search.':'Add a lead or review the website contact form.'}</p></div>
        :<section aria-label="Leads" className="rounded-xl border border-border bg-card">
          <ul className="divide-y divide-border">{rows.map(lead=><LeadRow crmReady={data?.crmState==='ready'} key={lead.id} lead={lead} canManage={canManage} onStatusChange={handleStatusChange} onSelect={setSelectedLead} isSelected={selectedLeads.has(lead.id)} onToggleSelect={toggleLeadSelection}/>)}</ul>
          {data&&data.pagination.totalPages>1&&<nav aria-label="Lead pages" className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-3 text-sm">
            <button disabled={page===1} className="console-action" onClick={()=>resetScope(page-1)}>Previous</button>
            Page {page} of {data.pagination.totalPages}
            <button disabled={page>=data.pagination.totalPages} className="console-action" onClick={()=>resetScope(page+1)}>Next</button>
          </nav>}
        </section>}
      {review&&visible.length>0&&<LeadSyncReview propertyId={currentProperty.id} propertyName={currentProperty.name} error={syncError} busy={syncingToCRM} leads={visible} onClose={()=>setReview(false)} onConfirm={handleBulkSyncToCRM}/>}
      {/* Lead Detail Drawer */}
      <LeadDetailDrawer key={`${currentProperty?.id}/${selectedLead?.id}`} lead={selectedLead?.property_id === currentProperty?.id ? selectedLead : null} onClose={() => setSelectedLead(null)} onStatusChange={handleStatusChange} controller={recordController} onOutcomeStatusSaved={(leadId) => void refreshCurrentLead(leadId)} propertyId={currentProperty?.id || ''}/>

      {/* Create Lead Modal */}
      {showCreateModal && <LeadRecordEditor controller={recordController} onClose={() => setShowCreateModal(false)} onSaved={() => { }}/>}
    </div>;
}
