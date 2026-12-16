import type { RecordLead } from './use-lead-records'
import { leadStage } from './lead-queue'

function cell(value: string | null | undefined): string {
  const raw = value ?? ''
  // Quoting alone does not prevent spreadsheet formula evaluation.
  const text = /^[\s\uFEFF]*[=+@-]/.test(raw) ? "'" + raw : raw
  return '"' + text.replaceAll('"', '""') + '"'
}

export function leadCsv(rows: RecordLead[], model?: string) {
  return [
    ['First name', 'Last name', 'Email', 'Phone', 'Source', 'Stage', 'Created (UTC)', 'Bedroom preference'],
    ...rows.map(r => [r.first_name, r.last_name, r.email, r.phone, r.source, leadStage(r.status, model),
      new Date(r.created_at).toISOString(), r.bedrooms]),
  ].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'
}

export async function loadExportRows(query: URLSearchParams, hash: string, count: number, actor: string, signal: AbortSignal) {
  const seen = new Set<string>()
  const rows: RecordLead[] = []
  const params = new URLSearchParams(query)
  params.set('expectedHash', hash)
  params.set('limit', '100')
  // The membership hash only covers lead revisions. Sort by the immutable
  // creation time so background edits to updated_at cannot reorder these pages.
  params.set('sortBy', 'created_at')
  const changed = 'The list or your access changed. Refresh leads and export again.'
  for (let page = 1; rows.length < count; page++) {
    params.set('page', String(page))
    const response = await fetch('/api/leads?' + params, {cache:'no-store', signal})
    if (!response.ok) throw new Error(changed)
    const data = await response.json()
    if (!data.canManage || data.actorId !== actor || data.hash !== hash || data.propertyId !== params.get('propertyId') ||
        data.pagination?.total !== count || data.pagination?.page !== page || !Array.isArray(data.leads) || !data.leads.length) throw new Error(changed)
    for (const lead of data.leads) {
      if (lead.property_id !== data.propertyId || !lead.id || seen.has(lead.id)) throw new Error(changed)
      seen.add(lead.id)
      rows.push(lead)
    }
    if (rows.length > count) throw new Error(changed)
  }
  return rows
}
