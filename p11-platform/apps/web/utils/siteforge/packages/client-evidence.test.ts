import { describe, it, expect } from 'vitest'
import { clientCopy, clientImage } from './client-evidence'

const encode = (text: string) => new TextEncoder().encode(text)
function files() {
  const pages = ['home', 'residences', 'amenities', 'gallery', 'contact'].map((slug) => ({
    slug,
    title: slug,
    contentFile: 'website/content/' + slug + '.html',
  }))
  const png = new Uint8Array(1200)
  png.set([137, 80, 78, 71, 13, 10, 26, 10])
  const screenshots = ['desktop', 'mobile'].map((viewport) => ({
    viewport,
    path: 'review/' + viewport + '.png',
  }))
  return {
    ...Object.fromEntries(
      pages.map((page) => [
        page.contentFile,
        encode(
          '<h1>' +
            page.title +
            '</h1><style>private CSS</style><p hidden>private text</p><p>' +
            'Welcome '.repeat(52) +
            '</p>',
        ),
      ]),
    ),
    'website/siteforge-content.json': encode(JSON.stringify({ version: 1, title: 'Example', pages })),
    'DESIGN.md': encode('Internal notes'),
    'source/private.pdf': encode('%PDF-private'),
    'design-review.json': encode(
      JSON.stringify({ version: 1, status: 'reviewed', iterations: [{}, {}], screenshots }),
    ),
    'review/desktop.png': png,
    'review/mobile.png': png,
  }
}
describe('private approval projection', () => {
  it('returns the text of the package pages, without code, files or design notes', () => {
    const pages = clientCopy(files())
    expect(pages).toHaveLength(5)
    expect(pages[0].text).toContain('Welcome')
    expect(JSON.stringify(pages)).not.toMatch(/<|private|Internal notes/)
  })
  it('returns only the reviewed viewport image, never an arbitrary archive entry', () => {
    const snapshot = files()
    expect(clientImage(snapshot, 'mobile')).toEqual(snapshot['review/mobile.png'])
    snapshot['design-review.json'] = encode(
      JSON.stringify({
        version: 1,
        status: 'reviewed',
        iterations: [{}, {}],
        screenshots: [{ viewport: 'desktop', path: 'source/private.pdf' }],
      }),
    )
    expect(() => clientImage(snapshot, 'desktop')).toThrow('Design review is incomplete')
  })
})
