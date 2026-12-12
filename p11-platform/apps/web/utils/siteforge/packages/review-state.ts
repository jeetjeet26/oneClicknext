export type DeliveryTarget = { id: string; websiteId: string; type: string; url: string }
export type DeliveryRelease = {
  id: string
  jobId: string
  kind: 'preview' | 'approve' | 'deploy'
  state: string
  targetId: string
  url: string
  previewId: string | null
  createdAt: string
  message?: string
  qualityVerified?: boolean
  matchesTarget?: boolean
}
export type DeliveryView = { targets: DeliveryTarget[]; releases: DeliveryRelease[] }

// History arrives newest first. A staging address is mutable, so a job's old
// success is not enough. A later start on that target also invalidates it.
export function deliveryForJob(view: DeliveryView | null, jobId: string) {
  const releases = view?.releases ?? []
  const history = releases.filter((item) => item.jobId === jobId)
  const saved = history.find((r) => r.kind === 'preview' && r.state === 'succeeded' && r.qualityVerified)
  const owner = saved && releases.find((r) => r.targetId === saved.targetId && r.kind !== 'approve')
  const target = view?.targets.find((t) => t.id === saved?.targetId && t.type === 'staging')
  const preview =
    saved && saved.matchesTarget !== false && owner?.id === saved.id && target?.url === saved.url
      ? saved
      : undefined
  const superseded = !!saved && !preview
  const approval =
    preview &&
    history.find((r) => r.kind === 'approve' && r.state === 'succeeded' && r.previewId === preview.id)
  const deployed = history.find(
    (r) =>
      r.kind === 'deploy' &&
      r.state === 'succeeded' &&
      r.matchesTarget !== false &&
      view?.targets.some((t) => t.type === 'production' && t.id === r.targetId && t.url === r.url) &&
      releases.find((other) => other.kind === 'deploy' && other.targetId === r.targetId)?.id === r.id,
  )
  const unresolved = history.some((r) => r.state === 'running' || r.state === 'uncertain')
  const status = !view
    ? 'Publication status unknown'
    : unresolved
      ? 'Check delivery'
      : deployed
        ? 'Live'
        : superseded
          ? 'Preview replaced'
          : approval
            ? 'Approved for publication'
            : preview
              ? 'Awaiting review'
              : 'Ready to stage'
  return { history, preview, owner, approval, deployed, unresolved, superseded, status }
}

export function websiteInstructions(input: {
  audience: string
  action: string
  reference: string
  notes: string
}) {
  return [
    input.audience.trim() && 'Audience: ' + input.audience.trim(),
    input.action.trim() && 'Primary action: ' + input.action.trim(),
    input.reference.trim() && 'Preferred reference: ' + input.reference.trim(),
    input.notes.trim(),
  ]
    .filter(Boolean)
    .join('\n')
}
