// A command can have committed even when its response was lost. Only a known
// rejection of a fresh command allows a new id without reading the old one.
export class SearchRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export async function saveSearchDecision<T>(
  submit: () => Promise<T>,
  confirm: () => Promise<void>,
  settle: () => void,
  existing: boolean,
): Promise<T | undefined> {
  let result: T
  try {
    result = await submit()
  } catch (error) {
    if (!existing && error instanceof SearchRequestError && [400, 401, 403, 404, 413, 422].includes(error.status)) {
      settle()
      throw error
    }
    // A timeout, conflicting decision or rejected cancellation can hide an
    // earlier success. Recover by reading once, never by repeating the write.
    try {
      await confirm()
      return undefined
    } catch {
      throw error
    }
  }
  settle()
  return result
}
