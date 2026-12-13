import { describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { api } from '@/convex/_generated/api'
import {
  convexHttp,
  passkeyMutation,
} from '@/components/newcomer/live/passkeyHttp'

/**
 * The first tip's passkey calls over plain HTTP: what Convex's own HTTP
 * client sends for a mutation (convex/browser http_client.js), and how a
 * refusal comes back (its code on `data`, as the flow reads it).
 */

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

describe('a passkey call over plain HTTP', () => {
  it("posts the function's own name and arguments, and answers its value", async () => {
    const fetchImpl = vi.fn(async () =>
      reply(200, { status: 'success', value: { challengeId: 'c1' } })
    )
    const value = await passkeyMutation(
      'https://quiet-fox-123.convex.cloud',
      api.passkeys.beginSignIn,
      { origin: 'https://quilltip.example' },
      fetchImpl as never
    )
    expect(value).toEqual({ challengeId: 'c1' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ]
    expect(url).toBe('https://quiet-fox-123.convex.cloud/api/mutation')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({
      path: getFunctionName(api.passkeys.beginSignIn),
      format: 'convex_encoded_json',
      args: [{ origin: 'https://quilltip.example' }],
    })
    // No session: nothing that would sign the call in.
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' })
  })

  it('with a time limit, a request that never answers ends as no answer', async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            init.signal?.addEventListener('abort', () =>
              reject(init.signal?.reason)
            )
          )
      )
      const asked = convexHttp(
        'https://quiet-fox-123.convex.cloud',
        'action',
        api.practice.grantKey,
        { extractable: false, devicePublicKey: 'k' },
        't',
        fetchImpl as never,
        { timeoutMs: 1_000 }
      )
      const outcome = asked.then(
        () => 'answered',
        () => 'no answer'
      )
      await vi.advanceTimersByTimeAsync(1_001)
      expect(await outcome).toBe('no answer')
    } finally {
      vi.useRealTimers()
    }
  })

  it("posts a lost passkey's outcome under its own name", async () => {
    const fetchImpl = vi.fn(async () =>
      reply(200, { status: 'success', value: { outcome: 'none' } })
    )
    await passkeyMutation(
      'https://quiet-fox-123.convex.cloud',
      api.passkeys.lostPasskeyOutcome,
      { challengeId: 'c1', credentialId: 'cred-1' },
      fetchImpl as never
    )
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(init.body as string).path).toBe(
      getFunctionName(api.passkeys.lostPasskeyOutcome)
    )
  })

  it('a refusal carries its code on data; a failure without data is a plain error', async () => {
    const refused = passkeyMutation(
      'https://x.convex.cloud',
      api.passkeys.beginSignIn,
      {},
      (async () =>
        reply(560, {
          status: 'error',
          errorMessage: 'Busy',
          errorData: { code: 'PASSKEY_BUSY_NETWORK' },
        })) as never
    )
    await expect(refused).rejects.toMatchObject({
      data: { code: 'PASSKEY_BUSY_NETWORK' },
    })
    const failed = passkeyMutation(
      'https://x.convex.cloud',
      api.passkeys.beginSignIn,
      {},
      (async () =>
        reply(560, { status: 'error', errorMessage: 'Server Error' })) as never
    )
    await expect(failed).rejects.toThrow('Server Error')
    await expect(failed).rejects.not.toHaveProperty('data')
  })

  it('no answer from the server is an error, never a value', async () => {
    await expect(
      passkeyMutation(
        'https://x.convex.cloud',
        api.passkeys.beginSignIn,
        {},
        (async () => new Response('Bad Gateway', { status: 502 })) as never
      )
    ).rejects.toThrow('Bad Gateway')
  })
})
