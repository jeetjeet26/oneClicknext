// Keep internal QA labels out of messages, audits and third-party prompts.
// Matches the validation used by community_public_name in Postgres.
export function safePublicName(value: unknown): string | null {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) return null
  const name = value.trim()
  return name.length > 0 && name.length <= 200 &&
    !/(?:^|[^a-z0-9])(?:qa|test|testing|fixture|fictional|placeholder|sandbox|demo)(?:$|[^a-z0-9])/i.test(name)
    ? name : null
}
