'use client'

import { WorkspaceDialog } from "@/components/ui/workspace-dialog"
import { useCallback, useEffect, useState } from 'react'
import {
  X, Star, Clock, AlertTriangle, ShieldAlert
} from 'lucide-react'
import { SentimentBadge } from './SentimentBadge'
import { PlatformIcon, PlatformName } from './PlatformIcon'
import { ReviewCasePanel } from './ReviewCasePanel'
import { ReviewAnalysisPanel } from './ReviewAnalysisPanel'
import { ReviewResponsePanel } from './ReviewResponsePanel'
import { ReviewTestimonialPanel } from './ReviewTestimonialPanel'
import { format, formatDistanceToNow } from 'date-fns'

interface ResponseRow {
  id: string
  response_text: string
  response_type: string
  status: string
  tone: string
  decision_reason?: string | null
  superseded_at?: string | null
  posting_mode?: string | null
  platform_response_id?: string | null
  provider_post_url?: string | null
  approved_at?: string | null
  posted_at?: string | null
  created_at: string
}

interface TestimonialApprovalRow {
  id: string
  status: 'active' | 'revoked'
  rights_basis: string
  rights_evidence: Record<string, unknown> | null
  approved_at: string
  revoked_at: string | null
  revocation_reason: string | null
}

interface Review {
  id: string
  platform: string
  reviewer_name: string | null
  reviewer_avatar_url: string | null
  rating: number | null
  review_text: string
  review_date: string | null
  sentiment: 'positive' | 'neutral' | 'negative' | null
  sentiment_score: number | null
  is_urgent: boolean
  response_status: string
  topics: string[]
  created_at: string
  review_responses?: ResponseRow[]
  review_testimonial_approvals?: TestimonialApprovalRow[]
  reputation_cases?: Array<{
    version: number
    id: string
    status: string
    priority: string | null
    risk_class: string | null
    policy_class: string | null
    journey_stage: string | null
    owner_profile_id: string | null
    sla_due_at: string | null
    remediation_state: string | null
  }>
}

interface CaseEvent {
  id: string
  event_type: string
  actor_profile_id: string | null
  payload: Record<string, unknown> | null
  created_at: string
}

interface CaseAnalysis {
  analysis_version: number
  taxonomy_version: string | null
  model: string | null
  prompt_version: string | null
  confidence: number | null
  severity: string | null
  risk_class: string | null
  policy_class: string | null
  policy_flags: unknown
  evidence: unknown
  journey_stage: string | null
  issue_domains: unknown
  summary: string | null
  recommended_action: string | null
}

interface ReviewDetailDrawerProps {
  propertyId: string
  review: Review
  onClose: () => void
  onUpdate?: (review: Review) => void
  onNext?: () => void
  opening?: boolean
  openError?: string
}

export function ReviewDetailDrawer({ propertyId, review: initialReview, onClose, onUpdate, onNext, opening, openError }: ReviewDetailDrawerProps) {
  // The drawer owns its data: it re-fetches the review after every mutation so
  // it never renders stale list state.
  const [review, setReview] = useState<Review>(initialReview)
  const [caseEvents, setCaseEvents] = useState<CaseEvent[]>([])
  const [caseAnalysis, setCaseAnalysis] = useState<CaseAnalysis | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const refreshReview = useCallback(async (notify = false) => {
    try {
      const [reviewRes, caseRes] = await Promise.all([
        propertyId
          ? fetch(
              `/api/reviewflow/reviews?propertyId=${propertyId}&reviewId=${initialReview.id}&limit=1`,
              { cache: 'no-store' }
            )
          : Promise.resolve(null),
        fetch(`/api/reviewflow/cases?propertyId=${propertyId}&reviewId=${initialReview.id}`, { cache: 'no-store' }),
      ])
      if(!reviewRes?.ok||!caseRes.ok)throw new Error('The saved review or case could not be refreshed. Reload before making another decision.')
      setActionError(null)
      if (reviewRes?.ok) {
        const data = await reviewRes.json()
        const fresh = Array.isArray(data.reviews) ? data.reviews[0] : null
        if (fresh) {setReview(fresh as Review); if (notify) onUpdate?.(fresh as Review)}
      }
      if (caseRes.ok) {
        const data = await caseRes.json()
        setCaseEvents(Array.isArray(data.events) ? data.events : [])
        setCaseAnalysis(data.analysis || null)
        if (data.case) {
          setReview((prev) => ({ ...prev, reputation_cases: [data.case] }))
        }
      }
    } catch(error) {
      setActionError(error instanceof Error?error.message:'The saved review could not be refreshed.')
    }
  }, [initialReview,propertyId,onUpdate])

  useEffect(() => {
    let disposed=false
    queueMicrotask(()=>{if(!disposed) void refreshReview()})
    return ()=>{disposed=true}
  }, [initialReview, refreshReview])

  const reputationCase = review.reputation_cases?.[0] || null
  return (
    <WorkspaceDialog label="Review details" onDismiss={onClose} className="ml-auto mr-0 my-0 h-dvh max-h-dvh w-full max-w-2xl overflow-y-auto">
        {/* Header */}
        <div className="sticky top-0 bg-white border-b border-slate-200 p-6 z-10">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-4">
              <PlatformIcon platform={review.platform} size={24} />
              <div>
                <h2 className="text-xl font-semibold text-slate-900">
                  Review from {review.reviewer_name || 'Anonymous'}
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-sm text-slate-500 mt-1">
                  <PlatformName platform={review.platform} />
                  <span>•</span>
                  <RatingDisplay rating={review.rating} />
                  {review.review_date && (
                    <>
                      <span>•</span>
                      <Clock className="w-3 h-3" />
                      <span>{format(new Date(review.review_date), 'MMM d, yyyy')}</span>
                    </>
                  )}
                </div>
              </div>
            </div>
            <button
              onClick={onClose}
              aria-label="Close review details"
              className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {openError && <p role="alert">{openError}</p>}
          <div className="flex flex-wrap items-center gap-2 mt-4">
            {onNext && <button className="ml-auto order-last rounded-lg border px-3 py-2 text-sm" disabled={opening} onClick={onNext}>{opening ? 'Opening…' : 'Next review'}</button>}
            <SentimentBadge sentiment={review.sentiment} isUrgent={review.is_urgent} />
            <ResponseStatusBadge status={review.response_status} />
            {reputationCase && <CaseBadge status={reputationCase.status} priority={reputationCase.priority} />}
            {reputationCase?.policy_class && reputationCase.policy_class !== 'standard' && (
              <span className="text-xs px-2.5 py-1 rounded-full bg-purple-100 text-purple-700">
                <ShieldAlert className="w-3 h-3 inline mr-1" />
                {formatLabel(reputationCase.policy_class)}
              </span>
            )}
          </div>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6">
          {actionError&&<div role="alert" className="text-sm text-red-600"><p>{actionError}</p><button className="mt-2 rounded-lg border px-3 py-2" onClick={()=>void refreshReview()} aria-label="Reload review">Refresh</button></div>}
          {/* Review Text (source evidence) */}
          <div>
            <h3 className="text-sm font-medium text-slate-500 mb-2">
              Review content
            </h3>
            <div className="bg-slate-50 rounded-xl p-4">
              <p className="text-slate-700 whitespace-pre-wrap">
                {review.review_text}
              </p>
            </div>
          </div>

          {(review.is_urgent || reputationCase?.risk_class || caseAnalysis?.recommended_action) && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              <strong>{review.is_urgent ? 'Urgent · ' : ''}{reputationCase?.risk_class ? formatLabel(reputationCase.risk_class)+' risk' : 'Review before responding'}</strong>
              {caseAnalysis?.recommended_action && <p>{caseAnalysis.recommended_action}</p>}
            </div>
          )}
          <ReviewResponsePanel propertyId={propertyId} reviewId={review.id} onSaved={()=>{void refreshReview(true)}}/>

          <details><summary className="cursor-pointer py-3 font-medium">Case, assignment and tickets</summary>
          {/* Case panel */}
          {reputationCase && (
            <div className="rounded-xl border border-slate-200 p-4">
              <h3 className="text-sm font-medium text-slate-500 mb-3">
                Reputation case
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
                <CaseField label="Status" value={formatLabel(reputationCase.status)} />
                <CaseField label="Priority" value={formatLabel(reputationCase.priority)} />
                <CaseField label="Risk" value={formatLabel(reputationCase.risk_class)} />
                <CaseField label="Journey stage" value={formatLabel(reputationCase.journey_stage)} />
                <CaseField label="Remediation" value={formatLabel(reputationCase.remediation_state)} />
                <CaseField
                  label="SLA Due"
                  value={
                    reputationCase.sla_due_at
                      ? formatDistanceToNow(new Date(reputationCase.sla_due_at), { addSuffix: true })
                      : '—'
                  }
                  danger={
                    !!reputationCase.sla_due_at &&
                    new Date(reputationCase.sla_due_at) < new Date() &&
                    !['resolved', 'dismissed'].includes(reputationCase.status)
                  }
                />
              </div>
            </div>
          )}

          <ReviewCasePanel propertyId={propertyId} reviewId={review.id} refreshVersion={reputationCase?.version} onSaved={()=>{void refreshReview(true)}}/>

          </details>
          <details><summary className="cursor-pointer py-3 font-medium">Analysis and evidence</summary>
          <ReviewAnalysisPanel propertyId={propertyId} reviewId={review.id} onApplied={()=>{void refreshReview(true)}}/>
          {/* Classification */}
          {(review.sentiment || caseAnalysis) && (
            <div>
              <h3 className="text-sm font-medium text-slate-500 mb-2">
                Classification
              </h3>
              <div className="bg-slate-50 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-600">Sentiment score</span>
                  <SentimentMeter score={review.sentiment_score} />
                </div>
                {caseAnalysis?.summary && (
                  <p className="text-sm text-slate-700">{caseAnalysis.summary}</p>
                )}
                {caseAnalysis?.recommended_action && (
                  <p className="text-sm text-slate-600">
                    <span className="font-medium">Recommended:</span> {caseAnalysis.recommended_action}
                  </p>
                )}
                {Array.isArray(caseAnalysis?.evidence) && caseAnalysis.evidence.length > 0 && (
                  <div>
                    <span className="text-sm text-slate-600 block mb-1">Cited evidence</span>
                    <ul className="list-disc pl-5 text-sm text-slate-600 space-y-1">
                      {(caseAnalysis.evidence as Array<string|{quote:string;claim:string}>).slice(0, 5).map((evidence, i) => (
                        <li key={i}>{typeof evidence==='string'?evidence:<><span className="font-medium">{evidence.claim}</span> — &ldquo;{evidence.quote}&rdquo;</>}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {review.topics && review.topics.length > 0 && (
                  <div>
                    <span className="text-sm text-slate-600 block mb-2">Topics mentioned</span>
                    <div className="flex flex-wrap gap-2">
                      {review.topics.map((topic, i) => (
                        <span
                          key={i}
                          className="text-sm px-3 py-1 bg-white border border-slate-200 rounded-full"
                        >
                          {topic}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {caseAnalysis && (
                  <p className="text-xs text-slate-400">
                    Analysis v{caseAnalysis.analysis_version}
                    {caseAnalysis.model ? ` • ${caseAnalysis.model}` : ''}
                    {caseAnalysis.prompt_version ? ` • ${caseAnalysis.prompt_version}` : ''}
                    {typeof caseAnalysis.confidence === 'number'
                      ? ` • confidence ${(caseAnalysis.confidence * 100).toFixed(0)}%`
                      : ''}
                  </p>
                )}
              </div>
            </div>
          )}

          </details>
          <details><summary className="cursor-pointer py-3 font-medium">Testimonial permissions</summary>
          <ReviewTestimonialPanel propertyId={propertyId} reviewId={review.id} onSaved={()=>{void refreshReview(true)}}/>

          </details>
          <details><summary className="cursor-pointer py-3 font-medium">Review history</summary>
          {/* Immutable case timeline */}
          {caseEvents.length > 0 && (
            <div>
              <h3 className="text-sm font-medium text-slate-500 mb-2">
                Case timeline
              </h3>
              <div className="space-y-0">
                {caseEvents.map((event, index) => (
                  <div key={event.id} className="flex gap-3">
                    <div className="flex flex-col items-center">
                      <div className="w-2 h-2 rounded-full bg-indigo-400 mt-1.5" />
                      {index < caseEvents.length - 1 && (
                        <div className="w-px flex-1 bg-slate-200" />
                      )}
                    </div>
                    <div className="pb-4">
                      <p className="text-sm text-slate-700">
                        {formatLabel(event.event_type)}
                      </p>
                      <p className="text-xs text-slate-400">
                        {format(new Date(event.created_at), 'MMM d, yyyy h:mm a')}
                      </p>
                      {typeof event.payload?.decisionReason === 'string' && (
                        <p className="text-xs text-slate-500 mt-0.5">
                          &ldquo;{event.payload.decisionReason}&rdquo;
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          </details>
        </div>
    </WorkspaceDialog>
  )
}

function formatLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return value
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function CaseField({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div>
      <p className="text-xs text-slate-400">{label}</p>
      <p className={`font-medium ${danger ? 'text-red-600' : 'text-slate-700'}`}>
        {value}
      </p>
    </div>
  )
}

function CaseBadge({ status, priority }: { status: string; priority: string | null }) {
  const isUrgent = priority === 'urgent' || priority === 'high'
  return (
    <span
      className={`text-xs px-2.5 py-1 rounded-full ${
        isUrgent
          ? 'bg-red-100 text-red-700'
          : 'bg-slate-100 text-slate-600'
      }`}
    >
      {isUrgent && <AlertTriangle className="w-3 h-3 inline mr-1" />}
      Case: {formatLabel(status)}
    </span>
  )
}

function RatingDisplay({ rating }: { rating: number | null }) {
  if (!rating) return <span>No rating</span>
  return (
    <div className="flex items-center gap-1">
      <Star className="w-4 h-4 fill-amber-400 text-amber-400" />
      <span>{rating}/5</span>
    </div>
  )
}

function ResponseStatusBadge({ status }: { status: string }) {
  const config: Record<string, { color: string; label: string }> = {
    pending: { color: 'bg-amber-100 text-amber-700', label: 'Pending' },
    draft: { color: 'bg-blue-100 text-blue-700', label: 'Draft' },
    draft_ready: { color: 'bg-blue-100 text-blue-700', label: 'Draft ready' },
    approved: { color: 'bg-indigo-100 text-indigo-700', label: 'Approved' },
    posted: { color: 'bg-emerald-100 text-emerald-700', label: 'Posted' },
    rejected: { color: 'bg-red-100 text-red-700', label: 'Rejected' },
    skipped: { color: 'bg-slate-100 text-slate-500', label: 'Skipped' }
  }

  const statusConfig = config[status] || config.pending

  return (
    <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${statusConfig.color}`}>
      {statusConfig.label}
    </span>
  )
}

function SentimentMeter({ score }: { score: number | null }) {
  if (score === null) return null

  const percentage = ((score + 1) / 2) * 100

  return (
    <div className="flex items-center gap-2">
      <div className="w-24 h-2 bg-slate-200 rounded-full overflow-hidden">
        <div
          className={`h-full transition-all ${
            score > 0.3 ? 'bg-emerald-500' :
            score < -0.3 ? 'bg-red-500' :
            'bg-amber-500'
          }`}
          style={{ width: `${percentage}%` }}
        />
      </div>
      <span className="text-sm font-medium text-slate-700">
        {score > 0 ? '+' : ''}{score.toFixed(2)}
      </span>
    </div>
  )
}
