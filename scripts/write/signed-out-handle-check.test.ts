/**
 * The signed-out link check, through the site's route: a status, or
 * `unchecked` for anything else (the account checks the link at publish).
 */
import { describe, expect, it } from 'vitest'
import {
  SIGNED_OUT_CHECK_PATH,
  checkHandleSignedOut,
} from '@/lib/profile/signedOutHandleCheck'

const answering =
  (body: unknown, status = 200): typeof fetch =>
  async () =>
    new Response(JSON.stringify(body), { status })

describe('the signed-out link check', () => {
  it('asks the route with the link, unstored', async () => {
    let seen: { url: string; init?: RequestInit } | null = null
    const fetcher = (async (url: string, init?: RequestInit) => {
      seen = { url, init }
      return new Response(JSON.stringify({ status: 'available' }))
    }) as unknown as typeof fetch
    expect(await checkHandleSignedOut('noor', undefined, fetcher)).toBe(
      'available'
    )
    expect(seen!.url).toBe(SIGNED_OUT_CHECK_PATH)
    expect(seen!.init?.method).toBe('POST')
    expect(JSON.parse(String(seen!.init?.body))).toEqual({ handle: 'noor' })
    expect(seen!.init?.cache).toBe('no-store')
  })

  it.each(['available', 'taken', 'invalid'])('answers %s', async (status) => {
    expect(
      await checkHandleSignedOut('noor', undefined, answering({ status }))
    ).toBe(status)
  })

  it('anything else is unchecked: a code, a refusal, a bad body, no network', async () => {
    for (const fetcher of [
      answering({ code: 'RATE_LIMITED' }),
      answering({ code: 'CHECK_UNAVAILABLE' }),
      answering({ code: 'ORIGIN_NOT_ALLOWED' }, 403),
      answering({ status: 'current' }),
      answering(null),
      (async () => new Response('not json')) as unknown as typeof fetch,
      (async () => {
        throw new TypeError('Failed to fetch')
      }) as unknown as typeof fetch,
    ])
      expect(await checkHandleSignedOut('noor', undefined, fetcher)).toBe(
        'unchecked'
      )
  })
})
