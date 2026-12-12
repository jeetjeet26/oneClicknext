type Page = { offset: number; count: number; hash: string }
export function ReportPagination({ page, disabled, onLoad }: {
  page: Page | null
  disabled: boolean
  onLoad: (offset: number, hash: string) => void
}) {
  if (!page) return null
  const { offset, count, hash } = page
  const button = 'rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-40'
  return <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
    <span>{count ? (offset + 1) + '–' + Math.min(offset + 20, count) + ' of ' + count : '0 records'}</span>
    <button className={button} type="button" aria-label="Previous page" disabled={disabled || offset === 0}
      onClick={() => onLoad(Math.max(0, offset - 20), hash)}>Previous</button>
    <button className={button} type="button" aria-label="Next page" disabled={disabled || offset + 20 >= count}
      onClick={() => onLoad(offset + 20, hash)}>Next</button>
  </div>
}
