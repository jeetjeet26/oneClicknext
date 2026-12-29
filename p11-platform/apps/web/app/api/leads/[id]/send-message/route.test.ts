import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const authGetUserMock = vi.fn()
const createClientMock = vi.fn()
const createServiceClientMock = vi.fn()
const validatePropertyAccessMock = vi.fn()
const sendMessageMock = vi.fn()
const replaceTemplateVariablesMock = vi.fn((template: string) => template)

vi.mock('@/utils/supabase/server', () => ({
  createClient: createClientMock,
}))

vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: createServiceClientMock,
}))

vi.mock('@/utils/services/auth-guard', () => ({
  validatePropertyAccess: validatePropertyAccessMock,
}))

vi.mock('@/utils/services/messaging', () => ({
  sendMessage: sendMessageMock,
  replaceTemplateVariables: replaceTemplateVariablesMock,
}))

type ConversationRow = { id: string; lead_id: string; property_id: string | null; channel: string }

// Applies every .eq() filter to the stored rows, so a lookup that omits a
// tenant filter would match (and reuse) another community's conversation.
function conversationsTable(rows: ConversationRow[]) {
  const eqCalls: Array<[string, unknown]> = []
  const inserts: Array<Record<string, unknown>> = []
  const table = {
    select: vi.fn(() => {
      const filters: Array<[string, unknown]> = []
      const query = {
        eq: vi.fn((column: string, value: unknown) => {
          eqCalls.push([column, value])
          filters.push([column, value])
          return query
        }),
        single: vi.fn(async () => {
          const match = rows.filter(row =>
            filters.every(([column, value]) => (row as Record<string, unknown>)[column] === value))
          return match.length === 1
            ? { data: { id: match[0].id }, error: null }
            : { data: null, error: { message: 'no single row' } }
        }),
      }
      return query
    }),
    insert: vi.fn((row: Record<string, unknown>) => {
      inserts.push(row)
      return {
        select: vi.fn(() => ({
          single: vi.fn(async () => ({ data: { id: 'conversation-new' }, error: null })),
        })),
      }
    }),
  }
  return { table, eqCalls, inserts }
}

describe('lead send-message route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    createClientMock.mockResolvedValue({
      auth: { getUser: authGetUserMock },
    })
    validatePropertyAccessMock.mockResolvedValue({
      authorized: true,
      orgId: 'org-1',
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns 401 when unauthorized', async () => {
    authGetUserMock.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const { POST } = await import('./route')
    const request = new Request('http://localhost/api/leads/lead-1/send-message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'email', message: 'Hello' }),
    }) as NextRequest

    const response = await POST(request, { params: Promise.resolve({ id: 'lead-1' }) })

    expect(response.status).toBe(401)
    expect(response.headers.get('x-request-id')).toBeTruthy()
    await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' })
  })

  it('returns 400 when the lead has no recipient for the chosen channel', async () => {
    authGetUserMock.mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    })
    createServiceClientMock.mockReturnValue({
      from: vi.fn((table: string) => {
        if (table === 'leads') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({
                  data: {
                    id: 'lead-1',
                    property_id: 'property-1',
                    first_name: 'Jane',
                    last_name: 'Doe',
                    email: null,
                    phone: null,
                    status: 'new',
                    properties: { id: 'property-1', name: 'The Beacon' },
                  },
                  error: null,
                }),
              })),
            })),
          }
        }

        throw new Error(`Unexpected table ${table}`)
      }),
    })

    const { POST } = await import('./route')
    const request = new Request('http://localhost/api/leads/lead-1/send-message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'email', message: 'Hello' }),
    }) as NextRequest

    const response = await POST(request, { params: Promise.resolve({ id: 'lead-1' }) })

    expect(response.status).toBe(400)
    expect(response.headers.get('x-request-id')).toBeTruthy()
    await expect(response.json()).resolves.toEqual({
      error: 'Lead has no email address',
    })
    expect(sendMessageMock).not.toHaveBeenCalled()
  })

  it('sends the message, logs it, and updates the lead', async () => {
    const messageInsert = vi.fn().mockResolvedValue({ error: null })
    const leadUpdateEq = vi.fn().mockResolvedValue({ error: null })
    authGetUserMock.mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    })
    sendMessageMock.mockResolvedValue({
      success: true,
      messageId: 'provider-message-1',
      channel: 'email',
    })

    createServiceClientMock.mockReturnValue({
      from: vi.fn((table: string) => {
        if (table === 'leads') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({
                  data: {
                    id: 'lead-1',
                    property_id: 'property-1',
                    first_name: 'Jane',
                    last_name: 'Doe',
                    email: 'jane@example.com',
                    phone: '5551112222',
                    status: 'new',
                    properties: { id: 'property-1', name: 'The Beacon' },
                  },
                  error: null,
                }),
              })),
            })),
            update: vi.fn(() => ({
              eq: leadUpdateEq,
            })),
          }
        }

        if (table === 'follow_up_templates') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                eq: vi.fn(() => ({
                  single: vi.fn().mockResolvedValue({
                    data: {
                      body: 'Hello {{first_name}}',
                      subject: 'Welcome {{first_name}}',
                    },
                    error: null,
                  }),
                })),
              })),
            })),
          }
        }

        if (table === 'conversations') {
          return conversationsTable([
            { id: 'conversation-1', lead_id: 'lead-1', property_id: 'property-1', channel: 'email' },
          ]).table
        }

        if (table === 'messages') {
          return {
            insert: messageInsert,
          }
        }

        throw new Error(`Unexpected table ${table}`)
      }),
    })

    const { POST } = await import('./route')
    const request = new Request('http://localhost/api/leads/lead-1/send-message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'email', templateSlug: 'welcome' }),
    }) as NextRequest

    const response = await POST(request, { params: Promise.resolve({ id: 'lead-1' }) })
    const json = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('x-request-id')).toBeTruthy()
    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'jane@example.com',
        channel: 'email',
      })
    )
    expect(messageInsert).toHaveBeenCalledWith({
      conversation_id: 'conversation-1',
      role: 'assistant',
      content: 'Hello {{first_name}}',
    })
    expect(leadUpdateEq).toHaveBeenCalledWith('id', 'lead-1')
    expect(json).toEqual({
      success: true,
      messageId: 'provider-message-1',
      channel: 'email',
    })
  })

  describe('sms reply ledger', () => {
    type LogResult = { data: { id: unknown } | null; error: { message: string } | null }
    function smsClient(
      rpc: ReturnType<typeof vi.fn>,
      logResult: () => Promise<LogResult> = async () => ({ data: { id: 'message-1' }, error: null }),
      conversationRows: ConversationRow[] = [
        { id: 'conversation-1', lead_id: 'lead-1', property_id: 'property-1', channel: 'sms' },
      ],
    ) {
      const conversations = conversationsTable(conversationRows)
      const messageSingle = vi.fn(logResult)
      const messageInsert = vi.fn(() => ({ select: vi.fn(() => ({ single: messageSingle })) }))
      const leadUpdate = vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) }))
      const client = {
        rpc,
        from: vi.fn((table: string) => {
          if (table === 'leads') {
            return {
              select: vi.fn(() => ({
                eq: vi.fn(() => ({
                  single: vi.fn().mockResolvedValue({
                    data: {
                      id: 'lead-1',
                      property_id: 'property-1',
                      first_name: 'Jane',
                      last_name: 'Doe',
                      email: null,
                      phone: '(202) 555-0102',
                      status: 'contacted',
                      properties: { id: 'property-1', name: 'The Beacon' },
                    },
                    error: null,
                  }),
                })),
              })),
              update: leadUpdate,
            }
          }
          if (table === 'conversations') return conversations.table
          if (table === 'messages') return { insert: messageInsert }
          throw new Error(`Unexpected table ${table}`)
        }),
      }
      return { client, messageInsert, leadUpdate, conversations }
    }

    function smsRequest() {
      return new Request('http://localhost/api/leads/lead-1/send-message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: 'sms', message: 'Your tour is confirmed' }),
      }) as NextRequest
    }

    beforeEach(() => {
      authGetUserMock.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
      sendMessageMock.mockResolvedValue({ success: true, messageId: 'telnyx-1', channel: 'sms' })
      vi.stubEnv('TELNYX_PHONE_NUMBER', '+12025550101')
    })

    afterEach(() => vi.unstubAllEnvs())

    const ok = { data: null, error: null }
    const rpcNames = (rpc: ReturnType<typeof vi.fn>) => rpc.mock.calls.map(call => call[0])

    it('records intent, logs the accepted message once, and links it when settling', async () => {
      const order: string[] = []
      const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => { void _args; order.push(name); return ok })
      sendMessageMock.mockImplementation(async () => {
        order.push('sendMessage')
        return { success: true, messageId: 'telnyx-1', channel: 'sms' }
      })
      const { client, messageInsert, leadUpdate } = smsClient(rpc, async () => {
        order.push('log_message')
        return { data: { id: 'message-1' }, error: null }
      })
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(200)
      expect(order).toEqual(['begin_sms_outbound_attempt', 'sendMessage', 'log_message', 'finish_sms_outbound_attempt'])
      expect(sendMessageMock).toHaveBeenCalledWith(
        expect.objectContaining({ to: '(202) 555-0102', channel: 'sms', from: '+12025550101' })
      )
      const begin = rpc.mock.calls[0][1] as { p_dispatch_id: string }
      expect(begin).toEqual({
        p_dispatch_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        p_property_id: 'property-1',
        p_lead_id: 'lead-1',
        p_sender: '+12025550101',
        p_recipient: '(202) 555-0102',
        p_source_kind: 'manual_sms',
      })
      expect(rpc).toHaveBeenLastCalledWith('finish_sms_outbound_attempt', {
        p_dispatch_id: begin.p_dispatch_id,
        p_state: 'accepted',
        p_provider_id: 'telnyx-1',
        p_message_id: 'message-1',
      })
      expect(messageInsert).toHaveBeenCalledTimes(1)
      expect(messageInsert).toHaveBeenCalledWith({
        conversation_id: 'conversation-1', role: 'assistant', content: 'Your tour is confirmed',
      })
      expect(leadUpdate).toHaveBeenCalledTimes(1)
      await expect(response.json()).resolves.toEqual({ success: true, messageId: 'telnyx-1', channel: 'sms' })
    })

    it.each([
      ['returns an error', async () => ({ data: null, error: { message: 'insert failed' } })],
      ['throws', async () => { throw new Error('db down') }],
      ['returns no id', async () => ({ data: { id: null }, error: null })],
    ])('still settles an accepted SMS when message logging %s', async (_label, logResult) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const rpc = vi.fn().mockResolvedValue(ok)
      const { client, messageInsert } = smsClient(rpc, logResult as () => Promise<LogResult>)
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(200)
      expect(messageInsert).toHaveBeenCalledTimes(1)
      expect(rpcNames(rpc)).toEqual(['begin_sms_outbound_attempt', 'finish_sms_outbound_attempt'])
      expect(rpc).toHaveBeenLastCalledWith('finish_sms_outbound_attempt', expect.objectContaining({
        p_state: 'accepted', p_provider_id: 'telnyx-1', p_message_id: null,
      }))
    })

    it('records the acceptance without a link when the ledger refuses the message link', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const rpc = vi.fn(async (name: string, args: Record<string, unknown>) =>
        name === 'finish_sms_outbound_attempt' && args.p_message_id
          ? { data: null, error: { message: 'Message does not match the SMS dispatch' } }
          : ok)
      const { client, messageInsert } = smsClient(rpc)
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(200)
      expect(messageInsert).toHaveBeenCalledTimes(1)
      expect(rpcNames(rpc)).toEqual([
        'begin_sms_outbound_attempt', 'finish_sms_outbound_attempt', 'finish_sms_outbound_attempt',
      ])
      expect(rpc.mock.calls[1][1]).toMatchObject({ p_state: 'accepted', p_message_id: 'message-1' })
      expect(rpc.mock.calls[2][1]).toMatchObject({ p_state: 'accepted', p_provider_id: 'telnyx-1', p_message_id: null })
    })

    it.each([[''], ['   ']])('returns 503 without sending when TELNYX_PHONE_NUMBER is %j', async value => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.stubEnv('TELNYX_PHONE_NUMBER', value)
      const rpc = vi.fn()
      createServiceClientMock.mockReturnValue(smsClient(rpc).client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(503)
      await expect(response.json()).resolves.toEqual({ error: 'SMS sender is not configured' })
      expect(sendMessageMock).not.toHaveBeenCalled()
      expect(rpc).not.toHaveBeenCalled()
    })

    it.each([
      ['returns an error', () => Promise.resolve({ data: null, error: { message: 'Lead does not match property and recipient' } })],
      ['throws', () => Promise.reject(new Error('network down'))],
    ])('returns 503 without sending when recording intent %s', async (_label, impl) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const rpc = vi.fn(impl)
      const { client, messageInsert } = smsClient(rpc)
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(503)
      expect(sendMessageMock).not.toHaveBeenCalled()
      expect(rpcNames(rpc)).toEqual(['begin_sms_outbound_attempt'])
      expect(messageInsert).not.toHaveBeenCalled()
    })

    it('settles a definite provider rejection (HTTP 400, not_sent) as failed', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      sendMessageMock.mockResolvedValue({
        success: false, error: 'Invalid destination number', channel: 'sms', deliveryCertainty: 'not_sent',
      })
      const rpc = vi.fn().mockResolvedValue(ok)
      const { client, messageInsert } = smsClient(rpc)
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(500)
      expect(rpc).toHaveBeenLastCalledWith('finish_sms_outbound_attempt', expect.objectContaining({
        p_state: 'failed', p_provider_id: null, p_message_id: null,
      }))
      expect(messageInsert).not.toHaveBeenCalled()
    })

    it.each([
      ['a transport failure', { success: false, error: 'fetch failed', channel: 'sms', deliveryCertainty: 'uncertain' }],
      ['a terminated stream', { success: false, error: 'terminated', channel: 'sms', deliveryCertainty: 'uncertain' }],
      ['an HTTP 502', { success: false, error: 'Telnyx API error (502)', channel: 'sms', deliveryCertainty: 'uncertain' }],
      ['an HTTP 408', { success: false, error: 'Telnyx API error (408)', channel: 'sms', deliveryCertainty: 'uncertain' }],
      ['an unknown error', { success: false, error: 'Unknown error', channel: 'sms', deliveryCertainty: 'uncertain' }],
      ['an unconfirmed 2xx acceptance', { success: false, error: 'SMS acceptance was not confirmed. Review delivery before retrying.', channel: 'sms', deliveryCertainty: 'uncertain' }],
      ['a failure without certainty', { success: false, error: 'Invalid destination number', channel: 'sms' }],
      ['a "terminated" failure without certainty', { success: false, error: 'terminated', channel: 'sms' }],
      ['success without a message id', { success: true, channel: 'sms' }],
      ['success with a blank message id', { success: true, messageId: '  ', channel: 'sms', deliveryCertainty: 'accepted' }],
      ['success with a whitespace message id', { success: true, messageId: '   ', channel: 'sms' }],
      ['success with a numeric message id', { success: true, messageId: 42, channel: 'sms', deliveryCertainty: 'accepted' }],
      ['success with an object message id', { success: true, messageId: {}, channel: 'sms', deliveryCertainty: 'accepted' }],
      ['success with not_sent certainty but no message id', { success: true, channel: 'sms', deliveryCertainty: 'not_sent' }],
    ])('settles %s as uncertain', async (_label, outcome) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      sendMessageMock.mockResolvedValue(outcome)
      const rpc = vi.fn().mockResolvedValue(ok)
      const { client, messageInsert, leadUpdate } = smsClient(rpc)
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(500)
      expect(rpcNames(rpc)).toEqual(['begin_sms_outbound_attempt', 'finish_sms_outbound_attempt'])
      expect(rpc).toHaveBeenLastCalledWith('finish_sms_outbound_attempt', expect.objectContaining({
        p_state: 'uncertain', p_provider_id: null, p_message_id: null,
      }))
      expect(messageInsert).not.toHaveBeenCalled()
      expect(leadUpdate).not.toHaveBeenCalled()
    })

    it('settles a thrown send as uncertain', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      sendMessageMock.mockRejectedValue(new Error('socket hang up'))
      const rpc = vi.fn().mockResolvedValue(ok)
      createServiceClientMock.mockReturnValue(smsClient(rpc).client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(500)
      expect(rpcNames(rpc)).toEqual(['begin_sms_outbound_attempt', 'finish_sms_outbound_attempt'])
      expect(rpc).toHaveBeenLastCalledWith('finish_sms_outbound_attempt', expect.objectContaining({ p_state: 'uncertain' }))
    })

    it('keeps an accepted SMS successful when settling the ledger fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const rpc = vi.fn(async (name: string) => name === 'finish_sms_outbound_attempt'
        ? { data: null, error: { message: 'db down' } }
        : ok)
      const { client, messageInsert } = smsClient(rpc)
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ success: true, messageId: 'telnyx-1', channel: 'sms' })
      expect(messageInsert).toHaveBeenCalledTimes(1)
    })

    it('scopes the SMS conversation lookup to the lead\'s property', async () => {
      const rpc = vi.fn().mockResolvedValue(ok)
      const { client, conversations, messageInsert } = smsClient(rpc)
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(200)
      expect(conversations.eqCalls).toEqual(expect.arrayContaining([
        ['lead_id', 'lead-1'], ['property_id', 'property-1'], ['channel', 'sms'],
      ]))
      expect(conversations.inserts).toEqual([])
      expect(messageInsert).toHaveBeenCalledWith(expect.objectContaining({ conversation_id: 'conversation-1' }))
    })

    it('does not reuse another community\'s SMS conversation for the same lead', async () => {
      const rpc = vi.fn().mockResolvedValue(ok)
      const { client, conversations, messageInsert } = smsClient(rpc, undefined, [
        { id: 'conversation-foreign', lead_id: 'lead-1', property_id: 'property-2', channel: 'sms' },
      ])
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(smsRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(200)
      expect(conversations.eqCalls).toContainEqual(['property_id', 'property-1'])
      expect(conversations.inserts).toEqual([
        { lead_id: 'lead-1', property_id: 'property-1', channel: 'sms' },
      ])
      expect(messageInsert).toHaveBeenCalledWith(expect.objectContaining({ conversation_id: 'conversation-new' }))
      expect(messageInsert).not.toHaveBeenCalledWith(expect.objectContaining({ conversation_id: 'conversation-foreign' }))
    })
  })

  describe('email conversation scoping', () => {
    function emailClient(conversationRows: ConversationRow[]) {
      const conversations = conversationsTable(conversationRows)
      const messageInsert = vi.fn().mockResolvedValue({ error: null })
      const client = {
        from: vi.fn((table: string) => {
          if (table === 'leads') {
            return {
              select: vi.fn(() => ({
                eq: vi.fn(() => ({
                  single: vi.fn().mockResolvedValue({
                    data: {
                      id: 'lead-1',
                      property_id: 'property-1',
                      first_name: 'Jane',
                      last_name: 'Doe',
                      email: 'jane@example.com',
                      phone: null,
                      status: 'new',
                      properties: { id: 'property-1', name: 'The Beacon' },
                    },
                    error: null,
                  }),
                })),
              })),
              update: vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) })),
            }
          }
          if (table === 'conversations') return conversations.table
          if (table === 'messages') return { insert: messageInsert }
          throw new Error(`Unexpected table ${table}`)
        }),
      }
      return { client, conversations, messageInsert }
    }

    function emailRequest() {
      return new Request('http://localhost/api/leads/lead-1/send-message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: 'email', message: 'Hello' }),
      }) as NextRequest
    }

    beforeEach(() => {
      authGetUserMock.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
      sendMessageMock.mockResolvedValue({ success: true, messageId: 'email-1', channel: 'email' })
    })

    it('scopes the email conversation lookup to the lead\'s property', async () => {
      const { client, conversations, messageInsert } = emailClient([
        { id: 'conversation-1', lead_id: 'lead-1', property_id: 'property-1', channel: 'email' },
      ])
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(emailRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(200)
      expect(conversations.eqCalls).toEqual(expect.arrayContaining([
        ['lead_id', 'lead-1'], ['property_id', 'property-1'], ['channel', 'email'],
      ]))
      expect(conversations.inserts).toEqual([])
      expect(messageInsert).toHaveBeenCalledWith(expect.objectContaining({ conversation_id: 'conversation-1' }))
    })

    it('does not reuse another community\'s email conversation for the same lead', async () => {
      const { client, conversations, messageInsert } = emailClient([
        { id: 'conversation-foreign', lead_id: 'lead-1', property_id: 'property-2', channel: 'email' },
      ])
      createServiceClientMock.mockReturnValue(client)

      const { POST } = await import('./route')
      const response = await POST(emailRequest(), { params: Promise.resolve({ id: 'lead-1' }) })

      expect(response.status).toBe(200)
      expect(conversations.inserts).toEqual([
        { lead_id: 'lead-1', property_id: 'property-1', channel: 'email' },
      ])
      expect(messageInsert).toHaveBeenCalledWith(expect.objectContaining({ conversation_id: 'conversation-new' }))
      expect(messageInsert).not.toHaveBeenCalledWith(expect.objectContaining({ conversation_id: 'conversation-foreign' }))
    })
  })
})
