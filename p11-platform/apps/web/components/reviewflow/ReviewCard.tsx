'use client'

import { Star, MessageCircle, Clock, ChevronRight, ArrowRight } from 'lucide-react'
import { SentimentBadge } from './SentimentBadge'
import { PlatformIcon } from './PlatformIcon'
import { formatDistanceToNow } from 'date-fns'

interface Review {
  id: string
  platform: string
  reviewer_name: string | null
  reviewer_avatar_url: string | null
  rating: number | null
  review_text: string
  review_date: string | null
  sentiment: 'positive' | 'neutral' | 'negative' | null
  is_urgent: boolean
  response_status: string
  topics: string[]
  review_responses?: Array<{
    id: string
    response_text: string
    status: string
    superseded_at?: string | null
  }>
}

interface ReviewCardProps {
  review: Review
  onClick?: () => void
  onGenerateResponse?: () => void
  compact?: boolean
}

export function ReviewCard({ review, onClick, onGenerateResponse, compact = false }: ReviewCardProps) {
  const latestResponse = review.review_responses?.find(item => !item.superseded_at && ['draft','approved','posted'].includes(item.status))
  const action = review.response_status === 'approved' ? 'Record publication'
    : review.response_status === 'draft_ready' ? 'Review reply'
    : review.response_status === 'pending' ? 'Draft reply' : 'View review'
  const name = review.reviewer_name || 'Anonymous'
  const open = onClick || onGenerateResponse
  const statusConfig: Record<string, { label: string; color: string }> = {
    pending: { label: 'Needs response', color: 'bg-amber-100 text-amber-700' },
    draft_ready: { label: 'Draft ready', color: 'bg-blue-100 text-blue-700' },
    approved: { label: 'Approved', color: 'bg-indigo-100 text-indigo-700' },
    posted: { label: 'Responded', color: 'bg-emerald-100 text-emerald-700' },
    skipped: { label: 'Skipped', color: 'bg-slate-100 text-slate-500' }
  }

  const status = statusConfig[review.response_status] || statusConfig.pending

  if (compact) {
    return (
      <button type="button" data-review-id={review.id}
        className="flex items-center gap-4 p-4 hover:bg-slate-50 cursor-pointer transition-colors rounded-lg"
        onClick={onClick}
      >
        <PlatformIcon platform={review.platform} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium text-slate-900">
              {review.reviewer_name || 'Anonymous'}
            </span>
            <RatingStars rating={review.rating} size="sm" />
          </div>
          <p className="text-sm text-slate-500 truncate">{review.review_text}</p>
        </div>
        <SentimentBadge sentiment={review.sentiment} isUrgent={review.is_urgent} size="sm" />
        <ChevronRight className="w-4 h-4 text-slate-400" />
      </button>
    )
  }

  return (
    <article className="relative min-w-0 break-words rounded-xl border border-slate-200 bg-white p-4 hover:shadow-md sm:p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <PlatformIcon platform={review.platform} />
          <div>
            <h4>
              <button type="button" data-review-id={review.id} onClick={open}
                className="text-left font-semibold text-slate-900 after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-indigo-600">
                {name}<span className="sr-only"> · {action}</span>
              </button>
            </h4>
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <RatingStars rating={review.rating} size="sm" />
              {review.review_date && (
                <>
                  <span>•</span>
                  <Clock className="w-3 h-3" />
                  <span>{formatDistanceToNow(new Date(review.review_date), { addSuffix: true })}</span>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <SentimentBadge sentiment={review.sentiment} isUrgent={review.is_urgent} />
          <span className={`text-xs px-2 py-1 rounded-full ${status.color}`}>
            {status.label}
          </span>
        </div>
      </div>

      {/* Review Text */}
      <p className="text-slate-700 mb-4 line-clamp-3">
        {review.review_text}
      </p>

      {/* Topics */}
      {review.topics && review.topics.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-4">
          {review.topics.map((topic, i) => (
            <span 
              key={i}
              className="text-xs px-2 py-1 bg-slate-100 text-slate-600 rounded-full"
            >
              {topic}
            </span>
          ))}
        </div>
      )}

      {/* Response Preview or Generate Button */}
      {latestResponse ? (
        <div className="bg-slate-50 rounded-lg p-3 mt-4">
          <div className="flex items-center gap-2 text-sm text-slate-500 mb-2">
            <MessageCircle className="w-4 h-4" />
            <span>Your response</span>
            {latestResponse.status === 'draft' && (
              <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">Draft</span>
            )}
          </div>
          <p className="text-sm text-slate-600 line-clamp-2">
            {latestResponse.response_text}
          </p>
        </div>
      ) : null}
      <span aria-hidden="true" className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-indigo-700">{action}<ArrowRight className="h-4 w-4"/></span>
    </article>
  )
}

function RatingStars({ rating, size = 'md' }: { rating: number | null; size?: 'sm' | 'md' }) {
  if (!rating) return null

  const sizeClasses = {
    sm: 'w-3 h-3',
    md: 'w-4 h-4'
  }

  return (
    <div role="img" aria-label={String(rating) + " of 5 stars"} className="flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((star) => (
        <Star
          key={star}
          className={`${sizeClasses[size]} ${
            star <= rating
              ? 'fill-amber-400 text-amber-400'
              : 'text-slate-300'
          }`}
        />
      ))}
    </div>
  )
}

