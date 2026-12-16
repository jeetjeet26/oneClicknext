export const exportBucket = 'brand-exports'
const id = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

/** Store the app URL, never a long-lived public link or a signed credential.
 * The route resolves the file only from the most recent approved export. */
export function brandExportLocation(property: string, brand: string, revision: number, request: string) {
  if (![property, brand, request].every(v => id.test(v)) || !Number.isSafeInteger(revision) || revision < 1) {
    throw new Error('Invalid brand export identity')
  }
  return {
    path: property + '/brand-book-' + brand + '-r' + revision + '-' + request + '.pdf',
    url: '/api/brandforge/export?brandAssetId=' + brand + '&version=' + revision + '&request=' + request,
  }
}
