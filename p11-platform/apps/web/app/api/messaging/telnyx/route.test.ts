import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from './route'

const { rpc, createServiceClient } = vi.hoisted(() => ({rpc: vi.fn(), createServiceClient: vi.fn()}))
vi.mock('@/utils/supabase/admin', () => ({createServiceClient}))
const keys = generateKeyPairSync('ed25519')
const sender = '+12025550101'
const recipient = '+12025550102'
function event(text: string, auto?: string, id?: string, to = [sender], payloadExtra: Record<string, unknown> = {}) {
  return JSON.stringify({data:{event_type:'message.received', ...(id === undefined ? {} : {id}), payload:{
    from:{phone_number:recipient}, to:to.map(phone_number => ({phone_number})), text, autoresponse_type:auto,
    ...payloadExtra,
  }}})
}
const fallbackId = (text: string, senders: string[], receivedAt = '') => createHash('sha256')
  .update(JSON.stringify(['telnyx_inbound_fallback_v1', recipient, senders, text, receivedAt])).digest('hex')
function request(body: string, signedBody = body, age = 0) {
  const time = String(Math.floor(Date.now()/1000) - age)
  const signature = sign(null, Buffer.from(time + '|' + signedBody), keys.privateKey)
  return new Request('https://example.invalid/api/messaging/telnyx',{method:'POST',body,
    headers:{'telnyx-timestamp':time,'telnyx-signature-ed25519':signature.toString('base64')}})
}
beforeEach(() => {
  rpc.mockReset().mockResolvedValue({data:{state:'routed',replyId:'reply-1'},error:null})
  createServiceClient.mockReset().mockImplementation(() => ({rpc}))
  vi.stubEnv('TELNYX_PUBLIC_KEY', keys.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64'))
})
afterEach(() => vi.unstubAllEnvs())
it.each([[' STOP ',undefined],['STOP ALL',undefined],['custom localized keyword','STOP']])('records only a signed opt-out for %s', async (text,auto) => {
  expect((await POST(request(event(text,auto,'evt-stop')))).status).toBe(204)
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(rpc).toHaveBeenCalledWith('record_workflow_sms_optout',{p_sender:sender,p_recipient:recipient})
})
it('records one opt-out per unique receiving number', async () => {
  const other = '+12025550103'
  expect((await POST(request(event('STOP',undefined,'evt-s2',[sender,other,sender])))).status).toBe(204)
  expect(rpc.mock.calls).toEqual([
    ['record_workflow_sms_optout',{p_sender:sender,p_recipient:recipient}],
    ['record_workflow_sms_optout',{p_sender:other,p_recipient:recipient}],
  ])
})
it('captures an ordinary signed reply without changing consent', async () => {
  expect((await POST(request(event('What time is the tour?',undefined,' evt-1 ')))).status).toBe(204)
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(rpc).toHaveBeenCalledWith('record_inbound_sms_reply',{
    p_senders:[sender],p_recipient:recipient,p_message_id:'evt-1',p_text:'What time is the tour?',
  })
  expect(rpc).not.toHaveBeenCalledWith('record_workflow_sms_optout',expect.anything())
})
it('captures a multi-destination reply in one call with every receiving number', async () => {
  const other = '+12025550103'
  expect((await POST(request(event('START',undefined,'evt-2',[other,sender,other])))).status).toBe(204)
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(rpc).toHaveBeenCalledWith('record_inbound_sms_reply',expect.objectContaining({
    p_senders:[sender,other].sort(),p_message_id:'evt-2',
  }))
})
it('prefers the provider message id over the webhook envelope id', async () => {
  expect((await POST(request(event('Hi',undefined,'evt-a',[sender],{id:' msg-1 '})))).status).toBe(204)
  expect((await POST(request(event('Hi',undefined,'evt-b',[sender],{id:'msg-1'})))).status).toBe(204)
  expect(rpc.mock.calls.map(call => call[1].p_message_id)).toEqual(['msg-1','msg-1'])
})
it('derives a semantic fallback id that ignores envelope formatting', async () => {
  const received = '2026-12-28T10:00:00Z'
  const compact = event('Hello there',undefined,undefined,[sender],{received_at:received})
  const spaced = JSON.stringify(JSON.parse(compact),null,2)
  expect((await POST(request(compact))).status).toBe(204)
  expect((await POST(request(spaced))).status).toBe(204)
  expect((await POST(request(event('Hello there',undefined,'   ',[sender],{id:'  ',received_at:received})))).status).toBe(204)
  const expected = fallbackId('Hello there',[sender],received)
  expect(rpc.mock.calls.map(call => call[1].p_message_id)).toEqual([expected,expected,expected])
})
it('stores an empty body when the reply has no text', async () => {
  expect((await POST(request(event(null as unknown as string,undefined,'evt-3')))).status).toBe(204)
  expect(rpc).toHaveBeenCalledWith('record_inbound_sms_reply',expect.objectContaining({p_text:''}))
})
it.each([
  [{state:'quarantined',replyId:'r',matchCount:2,blockerCount:0}],
  [{state:'replayed'}],
])('acknowledges a %o reply', async data => {
  rpc.mockResolvedValue({data,error:null})
  expect((await POST(request(event('Hi',undefined,'evt-q')))).status).toBe(204)
})
it('rejects a reply the database deems invalid', async () => {
  rpc.mockResolvedValue({data:{state:'invalid'},error:null})
  expect((await POST(request(event('Hi',undefined,'evt-i')))).status).toBe(400)
})
it.each([[null],[{}],[{state:'mystery'}]])('requests a retry for an unrecognized result %o', async data => {
  rpc.mockResolvedValue({data,error:null})
  expect((await POST(request(event('Hi',undefined,'evt-u')))).status).toBe(503)
})
it('requests a provider retry when the reply could not be saved', async () => {
  rpc.mockResolvedValue({data:null,error:{code:'unavailable'}})
  expect((await POST(request(event('Is parking included?',undefined,'evt-4')))).status).toBe(503)
})
it('requests a provider retry when suppression could not be saved', async () => {
  rpc.mockResolvedValue({error:{code:'unavailable'}})
  expect((await POST(request(event('STOP')))).status).toBe(503)
})
it.each([['an opt-out','STOP'],['a reply','Is parking included?']])('requests a provider retry when the database client cannot be created for %s', async (_label, text) => {
  createServiceClient.mockImplementation(() => { throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY') })
  expect((await POST(request(event(text,undefined,'evt-c'))))).toHaveProperty('status', 503)
  expect(rpc).not.toHaveBeenCalled()
})
it.each([['an opt-out','STOP'],['a reply','Is parking included?']])('requests a provider retry when the RPC rejects for %s', async (_label, text) => {
  rpc.mockRejectedValue(new TypeError('fetch failed'))
  expect((await POST(request(event(text,undefined,'evt-r'))))).toHaveProperty('status', 503)
  expect(rpc).toHaveBeenCalledTimes(1)
})
it('requests a provider retry when a later opt-out RPC rejects', async () => {
  rpc.mockResolvedValueOnce({data:null,error:null}).mockRejectedValueOnce(new Error('terminated'))
  expect((await POST(request(event('STOP',undefined,'evt-r2',[sender,'+12025550103']))))).toHaveProperty('status', 503)
  expect(rpc).toHaveBeenCalledTimes(2)
})
it('rejects a bad signature before reading the database', async () => {
  expect((await POST(request(event('STOP'),event('HELP')))).status).toBe(401)
  expect((await POST(request(event('Hi',undefined,'evt-5'),event('Hi',undefined,'evt-6')))).status).toBe(401)
  expect(rpc).not.toHaveBeenCalled()
})
it('rejects a stale timestamp before reading the database', async () => {
  expect((await POST(request(event('Hi',undefined,'evt-7'),undefined,3600))).status).toBe(401)
  expect((await POST(request(event('Hi',undefined,'evt-7'),undefined,301))).status).toBe(401)
  expect(rpc).not.toHaveBeenCalled()
})
it('rejects an oversized body before reading the database', async () => {
  const body = event('x'.repeat(70000),undefined,'evt-8')
  expect((await POST(request(body))).status).toBe(413)
  expect(rpc).not.toHaveBeenCalled()
})
it('ignores other event types', async () => {
  const body = JSON.stringify({data:{event_type:'message.sent',id:'evt-9',payload:{}}})
  expect((await POST(request(body))).status).toBe(204)
  expect(rpc).not.toHaveBeenCalled()
})
