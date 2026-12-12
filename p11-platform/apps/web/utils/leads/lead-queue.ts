type Identity = { id: string }
export function pageSelection<T extends Identity>(rows: T[], selected: Set<string>) {
  const visible = rows.filter((row) => selected.has(row.id))
  return {
    visible,
    checked: rows.length > 0 && visible.length === rows.length,
    mixed: visible.length > 0 && visible.length < rows.length,
  }
}
export function pageAfterRefresh(page: number, totalPages: number) {
  return Math.max(1, Math.min(page, totalPages))
}
export function leadStage(status: string, transaction?: string) {
  const labels: Record<string, string> = {
    new: 'New',
    contacted: 'Contacted',
    lost: 'Lost',
    tour_booked: 'Tour booked',
    toured: 'Toured',
    leased: 'Leased',
  }
  if (transaction === 'for_sale') {
    labels.tour_booked = 'Appointment booked'
    labels.toured = 'Appointment held'
  }
  if (!['rental', 'commercial_lease'].includes(transaction || '')) labels.leased = 'Lease on file'
  return labels[status] || 'Unknown stage'
}
