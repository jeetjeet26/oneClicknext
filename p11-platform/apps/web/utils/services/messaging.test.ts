import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const resendSendMock = vi.fn()
const resendCtorMock = vi.fn(function MockResend() {
  return {
    emails: {
      send: resendSendMock,
    },
  }
})
const fetchMock = vi.fn()

vi.mock('resend', () => ({
  Resend: resendCtorMock,
}))

describe('messaging service', () => {
  beforeEach(() => {
    vi.stubEnv('OUTBOUND_DELIVERY_PAUSED', 'false')
    vi.stubEnv('RESEND_FROM_EMAIL', 'fixture@example.com')
    vi.clearAllMocks()
    vi.resetModules()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('returns a clear error when sms provider env is missing', async () => {
    vi.stubEnv('TELNYX_API_KEY', '')
    vi.stubEnv('TELNYX_PHONE_NUMBER', '')
    const { sendSMS } = await import('./messaging')
    const result = await sendSMS('+15551112222', 'hello')

    expect(result).toEqual({
      success: false,
      error: 'SMS provider not configured (missing TELNYX_API_KEY or TELNYX_PHONE_NUMBER)',
      channel: 'sms',
      deliveryCertainty: 'not_sent',
    })
  })

  it('surfaces telnyx api errors from a json response body', async () => {
    vi.stubEnv('TELNYX_API_KEY', 'telnyx-key')
    vi.stubEnv('TELNYX_PHONE_NUMBER', '+15550000000')
    fetchMock.mockResolvedValue({
      ok: false,
      status: 422,
      text: vi.fn().mockResolvedValue(
        JSON.stringify({
          errors: [{ detail: 'Invalid destination number' }],
        })
      ),
    })

    const { sendSMS } = await import('./messaging')
    const result = await sendSMS('+15551112222', 'hello')

    expect(result).toEqual({
      success: false,
      error: 'Invalid destination number',
      channel: 'sms',
      deliveryCertainty: 'not_sent',
    })
  })

  describe('sms delivery certainty', () => {
    beforeEach(() => {
      vi.stubEnv('TELNYX_API_KEY', 'telnyx-key')
      vi.stubEnv('TELNYX_PHONE_NUMBER', '+15550000000')
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(console, 'log').mockImplementation(() => {})
    })

    const respond = (status: number, body: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
      text: vi.fn().mockResolvedValue(body === undefined ? '' : JSON.stringify(body)),
    })

    it.each([
      [400, 'not_sent'],
      [401, 'not_sent'],
      [422, 'not_sent'],
      [429, 'not_sent'],
      [408, 'uncertain'],
      [500, 'uncertain'],
      [502, 'uncertain'],
      [504, 'uncertain'],
    ])('classifies HTTP %i as %s', async (status, certainty) => {
      fetchMock.mockResolvedValue(respond(status, undefined))
      const { sendSMS } = await import('./messaging')
      expect(await sendSMS('+15551112222', 'hello')).toEqual({
        success: false,
        error: `Telnyx API error (${status})`,
        channel: 'sms',
        deliveryCertainty: certainty,
      })
    })

    it('marks a 2xx with a message id as accepted', async () => {
      fetchMock.mockResolvedValue(respond(200, { data: { id: 'msg-1' } }))
      const { sendSMS } = await import('./messaging')
      expect(await sendSMS('+15551112222', 'hello')).toEqual({
        success: true, messageId: 'msg-1', channel: 'sms', deliveryCertainty: 'accepted',
      })
    })

    it('trims a padded provider message id', async () => {
      fetchMock.mockResolvedValue(respond(200, { data: { id: '  telnyx-123  ' } }))
      const { sendSMS } = await import('./messaging')
      expect(await sendSMS('+15551112222', 'hello')).toEqual({
        success: true, messageId: 'telnyx-123', channel: 'sms', deliveryCertainty: 'accepted',
      })
    })

    it.each([
      ['a blank string', '  '],
      ['an empty string', ''],
      ['a number', 42],
      ['an object', {}],
      ['null', null],
      ['an array', []],
    ])('marks a 2xx whose message id is %s as uncertain', async (_label, id) => {
      fetchMock.mockResolvedValue(respond(200, { data: { id } }))
      const { sendSMS } = await import('./messaging')
      const result = await sendSMS('+15551112222', 'hello')
      expect(result).toEqual({
        success: false,
        error: 'SMS acceptance was not confirmed. Review delivery before retrying.',
        channel: 'sms',
        deliveryCertainty: 'uncertain',
      })
      expect(result.messageId).toBeUndefined()
    })

    it.each([
      ['no message id', respond(200, { data: {} })],
      ['an empty body', respond(202, undefined)],
      ['an unparseable body', { ok: true, status: 200, text: vi.fn().mockResolvedValue('{not json') }],
    ])('marks a 2xx with %s as uncertain', async (_label, response) => {
      fetchMock.mockResolvedValue(response)
      const { sendSMS } = await import('./messaging')
      expect(await sendSMS('+15551112222', 'hello')).toMatchObject({ success: false, deliveryCertainty: 'uncertain' })
    })

    it.each([
      ['a network failure', () => fetchMock.mockRejectedValue(new TypeError('fetch failed'))],
      ['a terminated body stream', () => fetchMock.mockResolvedValue({
        ok: true, status: 200, text: vi.fn().mockRejectedValue(new TypeError('terminated')),
      })],
      ['a non-Error throw', () => fetchMock.mockRejectedValue('boom')],
    ])('marks %s as uncertain', async (_label, arrange) => {
      arrange()
      const { sendSMS } = await import('./messaging')
      expect(await sendSMS('+15551112222', 'hello')).toMatchObject({ success: false, deliveryCertainty: 'uncertain' })
    })

    it('marks paused delivery as not_sent without calling the provider', async () => {
      vi.stubEnv('OUTBOUND_DELIVERY_PAUSED', 'true')
      const { sendSMS } = await import('./messaging')
      expect(await sendSMS('+15551112222', 'hello')).toMatchObject({ success: false, deliveryCertainty: 'not_sent' })
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  it('returns a clear error when email provider env is missing', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    const { sendEmail } = await import('./messaging')
    const result = await sendEmail('lead@example.com', 'Hello', 'Body text')

    expect(result).toEqual({
      success: false,
      error: 'Email provider not configured (missing RESEND_API_KEY)',
      channel: 'email',
    })
  })

  it('sends email with html and attachments via resend', async () => {
    vi.stubEnv('RESEND_API_KEY', 'resend-key')
    vi.stubEnv('RESEND_FROM_EMAIL', 'leasing@example.com')
    resendSendMock.mockResolvedValue({
      data: { id: 'email-1' },
      error: null,
    })

    const { sendEmail } = await import('./messaging')
    const result = await sendEmail(
      'lead@example.com',
      'Tour confirmed',
      'Plain body',
      undefined,
      '<p>Plain body</p>',
      [
        {
          filename: 'tour.ics',
          content: Buffer.from('BEGIN:VCALENDAR').toString('base64'),
          contentType: 'text/calendar',
        },
      ]
    )

    expect(result).toEqual({
      success: true,
      messageId: 'email-1',
      channel: 'email',
    })
    expect(resendCtorMock).toHaveBeenCalledWith('resend-key')
    expect(resendSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'leasing@example.com',
        to: 'lead@example.com',
        subject: 'Tour confirmed',
        text: 'Plain body',
        html: '<p>Plain body</p>',
        attachments: [
          expect.objectContaining({
            filename: 'tour.ics',
            content_type: 'text/calendar',
          }),
        ],
      }),
      undefined
    )
  })

  it('requires a subject when sending via the email channel', async () => {
    const { sendMessage } = await import('./messaging')
    const result = await sendMessage({
      to: 'lead@example.com',
      channel: 'email',
      body: 'Hello there',
    })

    expect(result).toEqual({
      success: false,
      error: 'Subject is required for email',
      channel: 'email',
    })
  })
})


describe('delivery containment', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks() })
  it('blocks email and SMS before any provider access by default', async () => {
    delete process.env.OUTBOUND_DELIVERY_PAUSED
    vi.stubGlobal('fetch', fetchMock)
    const { sendEmail, sendSMS } = await import('./messaging')
    expect((await sendEmail('fixture@example.com', 'Test', 'Body')).success).toBe(false)
    expect((await sendSMS('+15551112222', 'Body')).success).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled(); expect(resendSendMock).not.toHaveBeenCalled()
  })
  it('does not call an unacknowledged email successful', async () => {
    vi.stubEnv('OUTBOUND_DELIVERY_PAUSED', 'false'); vi.stubEnv('RESEND_API_KEY', 'fixture'); vi.stubEnv('RESEND_FROM_EMAIL', 'fixture@example.com')
    resendSendMock.mockResolvedValue({ data: {}, error: null })
    const { sendEmail } = await import('./messaging')
    expect(await sendEmail('fixture@example.com', 'Test', 'Body')).toMatchObject({ success: false, error: expect.stringContaining('not confirmed') })
  })
})
