import { describe, expect, it } from 'vitest'
import { canScheduleRevision, hasPublication, publicationPreview } from './editor-state'

describe('publication review', () => {
  const now = Date.parse('2026-12-11T12:00:00Z')
  const ready = {
    approved: true,
    captionEdits: false,
    sourceEdits: false,
    valid: true,
    currentSources: true,
    busy: false,
    time: '2026-12-11T13:00:00Z',
    targetCount: 2,
    resolvedCount: 2,
  }
  it('permits only approved, matching, future destinations', () => {
    expect(canScheduleRevision(ready, now)).toBe(true)
  })
  it.each([
    { approved: false },
    { captionEdits: true },
    { sourceEdits: true },
    { valid: false },
    { currentSources: false },
    { busy: true },
    { time: 'bad' },
    { time: '2026-12-11T12:00:00Z' },
    { targetCount: 0, resolvedCount: 0 },
    { targetCount: 21, resolvedCount: 21 },
    { resolvedCount: 1 },
  ])('blocks a stale, edited or incomplete request %o', (change) => {
    expect(canScheduleRevision({ ...ready, ...change }, now)).toBe(false)
  })
  it('checks the exact account and variant before queueing again', () => {
    const existing = { connection_id: 'a', variant_id: 'one', status: 'scheduled' }
    expect(hasPublication([existing], 'a', 'one')).toBe(true)
    expect(hasPublication([existing], 'b', 'one')).toBe(false)
    expect(hasPublication([existing], 'a', 'two')).toBe(false)
    expect(hasPublication([{ ...existing, status: 'cancelled' }], 'a', 'one')).toBe(false)
  })
})

describe('publication preview', () => {
  const post = {
    platform: 'facebook',
    caption: 'Tour today',
    hashtags: ['one', '#two'],
    content_format: 'text',
    media_urls: [],
    link_url: 'https://example.org/',
    call_to_action: 'Separate instruction',
    alt_text: null,
    platform_options: {},
  }
  it('uses the same composed caption as the adapter and only includes links that will be sent', () => {
    expect(publicationPreview(post)).toMatchObject({
      caption: 'Tour today\n\n#one #two',
      link: post.link_url,
      issue: '',
    })
    expect(publicationPreview({ ...post, platform: 'x' }).link).toBeNull()
    expect(publicationPreview({ ...post, content_format: 'image', media_urls: ['one'] })).toMatchObject({
      link: null,
      media: ['one'],
      issue: '',
    })
  })
  it('flags formats or media that the adapter would silently drop', () => {
    expect(
      publicationPreview({ ...post, content_format: 'image', media_urls: ['one', 'two'] }).issue,
    ).toBeTruthy()
    expect(
      publicationPreview({ ...post, platform: 'instagram', content_format: 'story', media_urls: ['one'] })
        .issue,
    ).toBeTruthy()
    expect(
      publicationPreview({
        ...post,
        platform: 'instagram',
        content_format: 'carousel',
        media_urls: ['one', 'two'],
      }),
    ).toMatchObject({ media: ['one', 'two'], issue: '' })
  })
})
