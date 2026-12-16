import { load } from 'cheerio'
import { readWebsitePlan, validateDesignEvidence } from './quality'
import { PackageError } from './contracts'

export function clientCopy(files: Record<string, Uint8Array>) {
  return readWebsitePlan(files).pages.map((page) => {
    const $ = load(new TextDecoder().decode(files[page.contentFile]))
    $('script,style,noscript,template,svg,[hidden],[aria-hidden="true"]').remove()
    $('br,h1,h2,h3,h4,h5,h6,p,li,div,section').after('\n')
    const text = $('body')
      .text()
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*/g, '\n')
      .trim()
    if (!text || text.length > 50000)
      throw new PackageError('Review this page with the P11 team before approving publication.', 409)
    return { title: page.title, text }
  })
}
export function clientImage(files: Record<string, Uint8Array>, viewport: 'desktop' | 'mobile') {
  validateDesignEvidence(files)
  const report = JSON.parse(new TextDecoder().decode(files['design-review.json'])) as {
    screenshots: { viewport: string; path: string }[]
  }
  const entry = report.screenshots.find((image) => image.viewport === viewport)
  if (!entry || !entry.path.startsWith('review/'))
    throw new PackageError('The selected preview is unavailable.', 409)
  return files[entry.path]
}
