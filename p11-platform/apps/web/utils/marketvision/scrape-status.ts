export type ScrapeStatus={id:string; state:string; error_code:string|null; created_at:string}

export const pageIssues:Record<string,string> = {
  http_error: 'The site declined the request or returned an error. Try a different public listing.',
  unsupported_content: 'Choose a public text or HTML page.',
  unsupported_encoding: 'This page format could not be read. Paste its pricing in the profile.',
  insufficient_text: 'The page returned too little readable text. Check the floor plan link or paste the pricing.',
  challenge_page: 'The site asks visitors to verify they are human. Review the page directly and paste the pricing.',
  unsafe_source: 'Check the saved website and choose a public page.',
  fetch_unconfirmed: 'The page did not return a confirmed result. Check the website before trying again.',
  source_or_access_changed: 'The source or account changed. Review the current link before trying again.',
}

export function sourceStatus(row:ScrapeStatus) {
  switch(row.state){
    case 'running': return 'Reading the saved page…'
    case 'queued': return 'Page request queued…'
    case 'held': return 'Page could not be collected. '+(pageIssues[row.error_code || ''] || 'Check the request in Manage sources and pricing.')
    case 'received': return 'Page received. Review the pricing in the full profile before saving changes.'
    case 'stopped': return 'Page request stopped. No prices changed.'
    default: return 'Check the page request in the full profile.'
  }
}
