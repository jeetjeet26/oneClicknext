import { describe, it, expect, vi } from 'vitest'
import { SearchRequestError, saveSearchDecision } from './recovery'

describe('search request recovery', () => {
  it.each([400,401,403,404,413,422])('allows a corrected search after a definite %i rejection', async status => {
    const clear=vi.fn(), read=vi.fn()
    await expect(saveSearchDecision(async()=>{throw new SearchRequestError('declined',status)},read,clear,false)).rejects.toThrow('declined')
    expect(clear).toHaveBeenCalledOnce()
    expect(read).not.toHaveBeenCalled()
  })
  it('keeps the old request if cancellation fails and the result is unknown', async () => {
    const clear=vi.fn(), read=vi.fn().mockRejectedValue(new Error('busy'))
    await expect(saveSearchDecision(async()=>{throw new SearchRequestError('sign in',401)},read,clear,true)).rejects.toThrow('sign in')
    expect(read).toHaveBeenCalledOnce()
    expect(clear).not.toHaveBeenCalled()
  })
  it.each([new Error('timeout'),new SearchRequestError('conflict',409),new SearchRequestError('retry',503)])('recovers by reading only once without retrying the action', async error=>{
    const clear=vi.fn(), read=vi.fn().mockResolvedValue(undefined), post=vi.fn().mockRejectedValue(error)
    expect(await saveSearchDecision(post,read,clear,false)).toBeUndefined()
    expect(read).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledOnce()
    expect(clear).not.toHaveBeenCalled()
  })
  it('settles before loading secondary pages', async()=>{
    const clear=vi.fn()
    expect(await saveSearchDecision(async()=>true,vi.fn(),clear,false)).toBe(true)
    expect(clear).toHaveBeenCalledOnce()
  })
})
