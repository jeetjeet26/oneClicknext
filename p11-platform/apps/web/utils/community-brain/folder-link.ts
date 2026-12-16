import type { AssetSourceProvider } from '@/utils/siteforge/assets/contracts'

/** Accept only a provider identifier or that provider's canonical folder web URL.
 * Never forward a URL, query parameters or a shared-link key to a provider. */
export function folderIdentifier(provider: AssetSourceProvider, raw: string): string | null {
  let value = raw.trim()
  if (!value || value.length > 1000) return null
  if (/^https:/i.test(value)) {
    try {
      const url = new URL(value)
      if (url.username || url.password || url.port) return null
      if (provider === 'google_drive' && url.hostname === 'drive.google.com') {
        value = url.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([a-zA-Z0-9_-]+)\/?$/)?.[1] ?? ''
      } else if (provider === 'dropbox' && ['www.dropbox.com','dropbox.com'].includes(url.hostname) && url.pathname.startsWith('/home/')) {
        value = decodeURIComponent(url.pathname.slice(5))
      } else return null
    } catch { return null }
  }
  if (provider === 'google_drive') return /^[A-Za-z0-9_-]{10,256}$/.test(value) ? value : null
  const path = value.replace(/\/+$/, '')
  if (!path.startsWith('/') || /[\\?#]/.test(path) || Array.from(path).some(char => char.charCodeAt(0)<32)) return null
  return path.slice(1).split('/').every(s => s.trim() && s !== '.' && s !== '..') ? path : null
}
