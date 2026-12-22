// Resolve new work only. A saved model intent must retain its original identity.
export const DEFAULT_TEXT_MODEL = 'gpt-6-luna'
const retiredText = /^(openai\/)?gpt-(?:4o|4\.1)(?:-mini)?(?:-\d{4}-\d{2}-\d{2})?$/i

export function textModel(configured?: string, fallback: string = DEFAULT_TEXT_MODEL): string {
  const name = configured?.trim()
  if (!name) return fallback
  const replaced = name.match(retiredText)
  return replaced ? (replaced[1] || '') + DEFAULT_TEXT_MODEL : name
}

// Preserve the original non-reasoning output budgets and sampling on Luna.
// Keep other providers' gateway parameters unchanged.
export function chatOptions(model: string, limit?: number, temperature?: number) {
  const luna = /^(?:openai\/)?gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/i.test(model)
  const modern = /^(?:openai\/)?gpt-[5-9]/i.test(model)
  return {
    ...(luna ? { reasoning_effort: 'none' as const } : {}),
    ...(limit === undefined ? {} : modern ? { max_completion_tokens: limit } : { max_tokens: limit }),
    ...(temperature !== undefined && (luna || !modern) ? { temperature } : {}),
  }
}
