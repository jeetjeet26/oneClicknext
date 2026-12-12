import { composeCaption } from './adapters/types'

export type ReviewTarget = {
  variant_id: string
  connection_id: string
  status: string
}

export function canScheduleRevision(
  input: {
    approved: boolean
    captionEdits: boolean
    sourceEdits: boolean
    valid: boolean
    currentSources: boolean
    busy: boolean
    time: string
    targetCount: number
    resolvedCount: number
  },
  now = Date.now(),
) {
  return (
    input.approved &&
    !input.captionEdits &&
    !input.sourceEdits &&
    input.valid &&
    input.currentSources &&
    !input.busy &&
    Date.parse(input.time) > now &&
    input.targetCount > 0 &&
    input.targetCount <= 20 &&
    input.resolvedCount === input.targetCount
  )
}

export function hasPublication(publications: ReviewTarget[], connectionId: string, variantId: string) {
  return publications.some(
    (p) =>
      p.variant_id === variantId &&
      p.connection_id === connectionId &&
      !['cancelled', 'failed'].includes(p.status),
  )
}

// Mirror the supported payload of each publishing adapter. A separate call to
// action is editorial guidance only. It must be in the caption to be sent.
export const DRAFT_FORMATS = {
  instagram: ['image', 'carousel', 'reel'],
  facebook: ['text', 'image', 'video'],
  linkedin: ['text', 'image'],
  tiktok: ['video', 'image', 'carousel'],
  x: ['text', 'image', 'video'],
} as const

type Post = {
  platform: string
  caption: string
  hashtags: string[]
  content_format: string
  media_urls: string[]
  link_url: string | null
  call_to_action: string | null
  alt_text: string | null
  platform_options: Record<string, unknown>
}

export function publicationPreview(post: Post) {
  const { platform, content_format: format } = post
  const caption = composeCaption({
    caption: post.caption,
    hashtags: post.hashtags ?? [],
    callToAction: post.call_to_action,
    linkUrl: post.link_url,
    mediaUrls: post.media_urls,
    contentFormat: format,
    altText: post.alt_text,
    platformOptions: post.platform_options,
  })
  const video = ['video', 'reel'].includes(format)
  const count =
    format === 'text'
      ? 0
      : video
        ? 1
        : platform === 'tiktok' || (platform === 'instagram' && format === 'carousel')
          ? 10
          : platform === 'x'
            ? 4
            : 1
  const urls = post.media_urls ?? []
  const media = urls.slice(0, count)
  const link = !media.length && ['linkedin', 'facebook'].includes(platform) ? post.link_url : null
  let issue = ''
  if (format === 'story')
    issue = 'Stories cannot be posted as stories from this console. Choose a supported format in Sources.'
  else if (platform === 'linkedin' && video)
    issue = 'LinkedIn requires an image or text in this console. Change the format and file in Sources.'
  else if (format === 'text' && (platform === 'instagram' || platform === 'tiktok'))
    issue = 'Choose a media format and attach a file in Sources before scheduling.'
  else if (urls.length > count)
    issue = 'This format accepts up to ' + count + ' media files. Adjust the selected files in Sources.'
  else if ((format !== 'text' && !media.length) || (format === 'carousel' && media.length < 2))
    issue = 'Choose the required media files in Sources before scheduling.'
  else if (platform === 'tiktok' && caption.length > 2200)
    issue = 'Shorten the caption and hashtags to 2,200 characters.'
  return { caption, media, video, link, issue }
}
