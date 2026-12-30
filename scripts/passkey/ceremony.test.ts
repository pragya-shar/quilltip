/**
 * The browser side of a passkey ceremony (lib/passkey/ceremony.ts): WebAuthn
 * starts inside the tap when a fresh challenge is held, a challenge is used
 * once, and failures are named.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const startRegistration = vi.fn()
const startAuthentication = vi.fn()
const cancelCeremony = vi.fn()
// The helper's wrapper for errors of the device's create step, as shipped.
const { WebAuthnError } = vi.hoisted(() => ({
  WebAuthnError: class WebAuthnError extends Error {
    code: string
    constructor(o: { message: string; code: string; cause: Error }) {
      super(o.message, { cause: o.cause })
      this.name = o.cause.name
      this.code = o.code
    }
  },
}))
vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: (o: unknown) => startRegistration(o),
  startAuthentication: (o: unknown) => startAuthentication(o),
  WebAuthnAbortService: { cancelCeremony: () => cancelCeremony() },
  WebAuthnError,
  browserSupportsWebAuthn: () => librarySupports(),
}))
let librarySupports = () => true

const {
  createCeremony,
  failureOf,
  RENEW_BEFORE_MS,
  BEGIN_TIMEOUT_MS,
  USE_MARGIN_MS,
  RESEND_MARGIN_MS,
} = await import('../../lib/passkey/ceremony')
const { PROMPT_SEEN_MS } = await import('../../lib/passkey/promptWait')

let now = 1_000_000
let issued = 0
const begin = vi.fn(async () => ({
  challengeId: `c${++issued}`,
  expiresAt: now + 5 * 60_000,
  options: { challenge: `ch${issued}` } as never,
}))
const signIn = vi.fn(
  async (_provider: string, _params: Record<string, string>) => ({})
)

beforeEach(() => {
  issued = 0
  begin.mockClear()
  signIn.mockClear()
  startRegistration.mockReset()
  startAuthentication.mockReset()
  cancelCeremony.mockReset()
  startRegistration.mockResolvedValue({ id: 'x', rawId: 'x' })
  startAuthentication.mockResolvedValue({ id: 'x', rawId: 'x' })
  vi.stubGlobal('window', {
    location: { origin: 'http://localhost:4505' },
    PublicKeyCredential: function PublicKeyCredential() {},
  })
  vi.stubGlobal('navigator', {
    onLine: true,
    credentials: { create: () => {}, get: () => {} },
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const ceremony = (kind: 'register' | 'signIn' = 'register') =>
  createCeremony(kind, { begin, signIn, now: () => now })

describe('passkey ceremony', () => {
  describe('closed by the page, while nobody answers the sheet', () => {
    it.each(['register', 'signIn'] as const)(
      '%s ends cancelled, sends nothing, and the next tap works',
      async (kind) => {
        const start =
          kind === 'register' ? startRegistration : startAuthentication
        // Some browsers answer an abort with nothing at all.
        start.mockReturnValueOnce(new Promise(() => {}))
        const c = ceremony(kind)
        await c.prepare()
        expect([c.atDevice(), c.cancel()]).toEqual([false, false])
        const run = c.run()!
        expect(c.atDevice()).toBe(true)
        expect(c.cancel()).toBe(true)
        expect(cancelCeremony).toHaveBeenCalledTimes(1)
        expect(await run).toEqual({
          ok: false,
          failure: { kind: 'cancelled' },
        })
        expect(c.atDevice()).toBe(false)
        expect(signIn).not.toHaveBeenCalled()
        await c.prepare()
        expect(await c.run()).toMatchObject({ ok: true })
        c.dispose()
      }
    )

    it('does nothing once the device has answered', async () => {
      let land!: () => void
      signIn.mockReturnValueOnce(
        new Promise((resolve) => (land = () => resolve({})))
      )
      const c = ceremony()
      await c.prepare()
      const run = c.run()!
      await Promise.resolve()
      await Promise.resolve()
      await vi.waitFor(() => expect(signIn).toHaveBeenCalled())
      expect([c.atDevice(), c.cancel()]).toEqual([false, false])
      land()
      expect(await run).toMatchObject({ ok: true })
      c.dispose()
    })
  })

  describe('creating, when the answer is lost', () => {
    const lost = () =>
      Object.assign(new TypeError('Failed to fetch'), { name: 'TypeError' })

    const unknownX = {
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'x',
    }

    it('sends the same answer once more on the next tap; if it arrives, the account is made', async () => {
      const c = ceremony()
      await c.prepare()
      signIn.mockRejectedValueOnce(lost())
      expect(await c.run()).toEqual(unknownX)
      expect(c.lostCredential()).toBe('x')
      expect(c.hasFresh()).toBe(true)
      expect(await c.run()).toEqual({ ok: true, credentialId: 'x' })
      expect(startRegistration).toHaveBeenCalledTimes(1)
      expect(signIn.mock.calls.map((call) => call[1])).toEqual([
        {
          flow: 'register',
          challengeId: 'c1',
          response: '{"id":"x","rawId":"x"}',
        },
        {
          flow: 'register',
          challengeId: 'c1',
          response: '{"id":"x","rawId":"x"}',
        },
      ])
      expect(c.lostCredential()).toBeNull()
      c.dispose()
    })

    it('if the first answer had arrived, the resend is refused and the screen signs in with that passkey', async () => {
      const c = ceremony()
      await c.prepare()
      signIn.mockRejectedValueOnce(lost())
      signIn.mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          data: { code: 'CHALLENGE_USED', message: 'x' },
        })
      )
      await c.run()
      expect(await c.run()).toEqual(unknownX)
      // From now on: no more sends, no second passkey.
      expect(await c.run()).toEqual(unknownX)
      expect(startRegistration).toHaveBeenCalledTimes(1)
      expect(signIn).toHaveBeenCalledTimes(2)
      c.dispose()
    })

    it('a lost answer late in its challenge is not sent again, and never makes a second passkey', async () => {
      const c = ceremony()
      await c.prepare()
      signIn.mockRejectedValueOnce(lost())
      await c.run()
      now += 5 * 60_000 - RESEND_MARGIN_MS
      expect(await c.run()).toEqual(unknownX)
      expect(await c.run()).toEqual(unknownX)
      expect(startRegistration).toHaveBeenCalledTimes(1)
      expect(signIn).toHaveBeenCalledTimes(1)
      c.dispose()
    })

    it('a lost resend does not arm another send: at most one resend', async () => {
      const c = ceremony()
      await c.prepare()
      signIn.mockRejectedValueOnce(lost())
      signIn.mockRejectedValueOnce(lost())
      await c.run()
      expect(await c.run()).toEqual(unknownX)
      expect(await c.run()).toEqual(unknownX)
      expect(await c.run()).toEqual(unknownX)
      expect(signIn).toHaveBeenCalledTimes(2)
      expect(startRegistration).toHaveBeenCalledTimes(1)
      c.dispose()
    })

    it('a first answer refused as used, or a resend refused with another code, made no account', async () => {
      const used = Object.assign(new Error('x'), {
        data: { code: 'CHALLENGE_USED', message: 'x' },
      })
      const c = ceremony()
      await c.prepare()
      signIn.mockRejectedValueOnce(used)
      expect(await c.run()).toEqual({
        ok: false,
        failure: { kind: 'refused', code: 'CHALLENGE_USED' },
        credentialId: 'x',
      })
      expect(c.lostCredential()).toBeNull()
      c.dispose()
      const d = ceremony()
      await d.prepare()
      signIn.mockRejectedValueOnce(lost())
      signIn.mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          data: { code: 'ACCOUNTS_PAUSED', message: 'x' },
        })
      )
      await d.run()
      expect(await d.run()).toEqual({
        ok: false,
        failure: { kind: 'refused', code: 'ACCOUNTS_PAUSED' },
        credentialId: 'x',
      })
      expect(d.lostCredential()).toBeNull()
      d.dispose()
    })

    it('after a lost answer, fetches and renews no challenge it could never use', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const c = ceremony()
        await c.prepare()
        signIn.mockRejectedValueOnce(lost())
        await c.run()
        const asked = begin.mock.calls.length
        await vi.advanceTimersByTimeAsync(60 * 60_000)
        await c.prepare()
        expect(begin.mock.calls.length).toBe(asked)
        c.dispose()
      } finally {
        vi.useRealTimers()
      }
    })

    it('the next tap after a cancel opens the sheet again', async () => {
      const c = ceremony()
      await c.prepare()
      startRegistration.mockRejectedValueOnce(
        Object.assign(new Error('closed'), { name: 'NotAllowedError' })
      )
      expect(await c.run()).toEqual({
        ok: false,
        failure: { kind: 'cancelled' },
      })
      expect(c.isRunning()).toBe(false)
      await vi.waitFor(() => expect(c.hasFresh()).toBe(true))
      const again = c.run()
      expect(again).not.toBeNull()
      expect(startRegistration).toHaveBeenCalledTimes(2)
      await again
      c.dispose()
    })

    it('a server refusal or a cancel is not unknown, and keeps nothing', async () => {
      const c = ceremony()
      await c.prepare()
      signIn.mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          data: { code: 'ACCOUNTS_PAUSED', message: 'x' },
        })
      )
      expect(await c.run()).toEqual({
        ok: false,
        failure: { kind: 'refused', code: 'ACCOUNTS_PAUSED' },
        credentialId: 'x',
      })
      expect(c.lostCredential()).toBeNull()
      await vi.waitFor(() => expect(c.hasFresh()).toBe(true))
      startRegistration.mockRejectedValueOnce(
        Object.assign(new Error('closed'), { name: 'NotAllowedError' })
      )
      expect(await c.run()).toEqual({
        ok: false,
        failure: { kind: 'cancelled' },
      })
      expect(c.lostCredential()).toBeNull()
      c.dispose()
    })

    it('a lost sign-in answer is never unknown: sign-in makes nothing', async () => {
      const c = ceremony('signIn')
      await c.prepare()
      signIn.mockRejectedValueOnce(lost())
      const r = await c.run()
      expect(r).toMatchObject({ ok: false })
      expect((r as { failure: { kind: string } }).failure.kind).not.toBe(
        'unknown'
      )
      expect(c.lostCredential()).toBeNull()
      c.dispose()
    })
  })

  it('opens the system sheet inside the tap when a challenge is held', async () => {
    const c = ceremony()
    await c.prepare()
    const run = c.run()
    // Synchronously, before any await of ours.
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(startRegistration.mock.calls[0]![0]).toEqual({
      optionsJSON: { challenge: 'ch1' },
    })
    expect(await run).toEqual({ ok: true, credentialId: 'x' })
    expect(signIn).toHaveBeenCalledWith('passkey', {
      flow: 'register',
      challengeId: 'c1',
      response: JSON.stringify({ id: 'x', rawId: 'x' }),
    })
    c.dispose()
  })

  it('creating: the answer names the address its challenge gave, and the account made is that one; a sign-in names none', async () => {
    const account = { contractId: 'CNEW', network: 'Test network' }
    begin.mockImplementationOnce(async () => ({
      challengeId: `c${++issued}`,
      expiresAt: now + 5 * 60_000,
      options: { challenge: `ch${issued}` } as never,
      account,
    }))
    const c = ceremony()
    await c.prepare()
    expect(await c.run()).toEqual({ ok: true, credentialId: 'x', account })
    expect(signIn).toHaveBeenCalledWith('passkey', {
      flow: 'register',
      challengeId: 'c1',
      response: JSON.stringify({ id: 'x', rawId: 'x' }),
      address: 'CNEW',
    })
    c.dispose()
    // A refused answer carries no account.
    begin.mockImplementationOnce(async () => ({
      challengeId: `c${++issued}`,
      expiresAt: now + 5 * 60_000,
      options: { challenge: `ch${issued}` } as never,
      account,
    }))
    signIn.mockRejectedValueOnce(
      Object.assign(new Error('x'), {
        data: { code: 'PASSKEY_INVALID', message: 'x' },
      })
    )
    const refused = ceremony()
    await refused.prepare()
    expect(await refused.run()).toMatchObject({ ok: false })
    refused.dispose()
  })

  it('signs in with a get() over the held challenge', async () => {
    const c = ceremony('signIn')
    await c.prepare()
    void c.run()
    expect(startAuthentication).toHaveBeenCalledTimes(1)
    expect(startRegistration).not.toHaveBeenCalled()
    c.dispose()
  })

  it('signing in uses each challenge once and fetches the next one after a run', async () => {
    const c = ceremony('signIn')
    await c.prepare()
    await c.run()
    await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(2))
    await c.run()
    expect(
      signIn.mock.calls.map(
        (call) => (call[1] as { challengeId: string }).challengeId
      )
    ).toEqual(['c1', 'c2'])
    c.dispose()
  })

  it('creating: once the answer makes the account, no challenge is fetched, renewed or given', async () => {
    vi.useFakeTimers()
    try {
      const c = ceremony()
      await c.prepare()
      expect(begin).toHaveBeenCalledTimes(1)
      expect(await c.run()).toEqual({ ok: true, credentialId: 'x' })
      // Not after the run, and not at the used challenge's renewal time.
      now += 10 * 60_000
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(begin).toHaveBeenCalledTimes(1)
      await expect(c.prepare()).rejects.toMatchObject({
        data: { code: 'ALREADY_SIGNED_IN' },
      })
      expect(c.hasFresh()).toBe(false)
      expect(begin).toHaveBeenCalledTimes(1)
      c.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('creating: a refused or cancelled run still fetches the next challenge', async () => {
    const c = ceremony()
    await c.prepare()
    startRegistration.mockRejectedValueOnce(
      Object.assign(new Error('x'), { name: 'NotAllowedError' })
    )
    expect((await c.run())?.ok).toBe(false)
    await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(2))
    signIn.mockRejectedValueOnce(
      Object.assign(new Error('refused'), {
        data: { code: 'PASSKEY_INVALID', message: 'x' },
      })
    )
    expect((await c.run())?.ok).toBe(false)
    await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(3))
    c.dispose()
  })

  it('creating on a page that holds a session renews no held challenge', async () => {
    vi.useFakeTimers()
    try {
      let signedIn = false
      const c = createCeremony('register', {
        begin,
        signIn,
        now: () => now,
        signedIn: () => signedIn,
      })
      await c.prepare()
      signedIn = true
      // Past the held challenge's renewal time, by both clocks.
      now += 10 * 60_000
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(begin).toHaveBeenCalledTimes(1)
      // Signed out again: renewals start again with the next fetch.
      signedIn = false
      await c.prepare()
      expect(begin).toHaveBeenCalledTimes(2)
      c.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fetches and schedules nothing after dispose, even for a fetch already going', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let answer!: (v: unknown) => void
      begin.mockImplementationOnce(
        () => new Promise((r) => (answer = r)) as never
      )
      const c = ceremony()
      const going = c.prepare()
      c.dispose()
      answer({ challengeId: 'c1', expiresAt: now + 5 * 60_000, options: {} })
      await going
      // No renewal was scheduled: an hour later, still one fetch.
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(begin).toHaveBeenCalledTimes(1)
      await expect(c.prepare()).rejects.toThrow()
      expect(begin).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a run that ends after dispose fetches no next challenge', async () => {
    const c = ceremony()
    await c.prepare()
    let release!: (v: unknown) => void
    startRegistration.mockReturnValueOnce(new Promise((r) => (release = r)))
    const run = c.run()
    c.dispose()
    release({ id: 'x', rawId: 'x' })
    await run
    await new Promise((r) => setTimeout(r, 0))
    expect(begin).toHaveBeenCalledTimes(1)
  })

  it('says whether a usable challenge is held', async () => {
    const c = ceremony()
    expect(c.hasFresh()).toBe(false)
    await c.prepare()
    expect(c.hasFresh()).toBe(true)
    // Due for renewal, still usable for a tap.
    now += 5 * 60_000 - RENEW_BEFORE_MS + 1
    expect(c.hasFresh()).toBe(true)
    now = now - (5 * 60_000 - RENEW_BEFORE_MS + 1) + 5 * 60_000 - USE_MARGIN_MS
    expect(c.hasFresh()).toBe(false)
    c.dispose()
  })

  it('a tap while the renewal is on its way uses the old challenge', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const c = ceremony()
      await c.prepare()
      let answer!: (p: unknown) => void
      begin.mockImplementationOnce(
        () => new Promise((r) => (answer = r)) as never
      )
      // The renewal timer fires; its answer has not come.
      now += 5 * 60_000 - RENEW_BEFORE_MS
      await vi.advanceTimersByTimeAsync(5 * 60_000 - RENEW_BEFORE_MS)
      expect(begin).toHaveBeenCalledTimes(2)
      expect(c.hasFresh()).toBe(true)
      const run = c.run()
      expect(run).not.toBeNull()
      expect(startRegistration).toHaveBeenCalledTimes(1)
      expect(startRegistration.mock.calls[0]![0]).toEqual({
        optionsJSON: { challenge: 'ch1' },
      })
      answer({ challengeId: 'c9', expiresAt: now + 5 * 60_000, options: {} })
      await run
      c.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('with no usable challenge a tap starts nothing, returns null and fetches one', async () => {
    const c = ceremony()
    expect(c.run()).toBeNull()
    expect(startRegistration).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(c.hasFresh()).toBe(true))
    expect(begin).toHaveBeenCalledTimes(1)
    const run = c.run()
    expect(startRegistration).toHaveBeenCalledTimes(1)
    await run
    c.dispose()
  })

  it('a challenge request with no answer fails after the time limit, and the next one asks again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      begin.mockImplementationOnce(() => new Promise(() => {}) as never)
      const c = ceremony()
      const first = c.prepare()
      const settled = first.then(
        () => 'resolved',
        (e: Error) => e.name
      )
      await vi.advanceTimersByTimeAsync(BEGIN_TIMEOUT_MS + 1)
      expect(await settled).toBe('TimeoutError')
      await c.prepare()
      expect(begin).toHaveBeenCalledTimes(2)
      expect(c.hasFresh()).toBe(true)
      c.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a renewal that fails tells the screen, with no unhandled rejection', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const onStale = vi.fn()
      const c = createCeremony('register', {
        begin,
        signIn,
        now: () => now,
        onStale,
      })
      await c.prepare()
      begin.mockRejectedValueOnce(new Error('offline'))
      now += 5 * 60_000 - RENEW_BEFORE_MS
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(onStale).toHaveBeenCalledTimes(1)
      // The old challenge serves a tap until its last seconds, then not.
      expect(c.hasFresh()).toBe(true)
      now += RENEW_BEFORE_MS - USE_MARGIN_MS
      expect(c.hasFresh()).toBe(false)
      c.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a second tap while a run is going', async () => {
    const c = ceremony()
    await c.prepare()
    let release!: (v: unknown) => void
    startRegistration.mockReturnValueOnce(new Promise((r) => (release = r)))
    const first = c.run()
    expect(c.run()).toBeNull()
    release({ id: 'x', rawId: 'x' })
    await first
    c.dispose()
  })

  it('never opens the sheet after an await when the held challenge is about to end', async () => {
    const c = ceremony()
    await c.prepare()
    now += 5 * 60_000 - USE_MARGIN_MS
    expect(c.run()).toBeNull()
    await vi.waitFor(() => expect(c.hasFresh()).toBe(true))
    expect(begin).toHaveBeenCalledTimes(2)
    expect(startRegistration).not.toHaveBeenCalled()
    const run = c.run()
    expect(startRegistration).toHaveBeenCalledTimes(1)
    await run
    expect(signIn.mock.calls[0]![1]).toMatchObject({ challengeId: 'c2' })
    c.dispose()
  })

  it('names a cancel, a refusal and a missing WebAuthn', async () => {
    expect(
      failureOf(Object.assign(new Error('x'), { name: 'NotAllowedError' }))
    ).toEqual({ kind: 'cancelled' })
    expect(failureOf({ data: { code: 'PASSKEY_NOT_RECOGNIZED' } })).toEqual({
      kind: 'refused',
      code: 'PASSKEY_NOT_RECOGNIZED',
    })
    vi.stubGlobal('window', { location: { origin: 'http://localhost:4505' } })
    const c = ceremony()
    expect(await c.run()).toEqual({
      ok: false,
      failure: { kind: 'unsupported' },
    })
    expect(begin).not.toHaveBeenCalled()
  })

  it('WebAuthn here, but the library says it is not: no passkeys, never a failure, and no prompt', async () => {
    // WebKit on Linux: PublicKeyCredential is an object, and the library
    // checks for a function before any prompt.
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:4505' },
      PublicKeyCredential: {},
    })
    librarySupports = () => false
    try {
      for (const kind of ['register', 'signIn'] as const) {
        const c = ceremony(kind)
        await c.prepare()
        expect(await c.run()).toEqual({
          ok: false,
          failure: { kind: 'unsupported' },
        })
      }
      expect(startRegistration).not.toHaveBeenCalled()
      expect(startAuthentication).not.toHaveBeenCalled()
    } finally {
      librarySupports = () => true
    }
  })

  it('reports a cancelled system sheet and sends nothing', async () => {
    const c = ceremony()
    await c.prepare()
    startRegistration.mockRejectedValueOnce(
      Object.assign(new Error('x'), { name: 'NotAllowedError' })
    )
    expect(await c.run()).toEqual({ ok: false, failure: { kind: 'cancelled' } })
    expect(signIn).not.toHaveBeenCalled()
    c.dispose()
  })
})

describe('creating on a retired page', () => {
  const retiredCode = {
    ok: false,
    failure: { kind: 'refused', code: 'PAGE_RETIRED' },
  }
  const withRetired = (kind: 'register' | 'signIn', retired: () => boolean) =>
    createCeremony(kind, { begin, signIn, now: () => now, retired })

  it('asks for no challenge: prepare is refused with the page-retired code', async () => {
    const c = withRetired('register', () => true)
    await expect(c.prepare()).rejects.toMatchObject({
      data: { code: 'PAGE_RETIRED' },
    })
    expect(begin).not.toHaveBeenCalled()
    expect(c.hasFresh()).toBe(false)
    c.dispose()
  })

  it('opens no system sheet and sends nothing, with a challenge held from before', async () => {
    let retired = false
    const c = withRetired('register', () => retired)
    await c.prepare()
    expect(c.hasFresh()).toBe(true)
    retired = true
    expect(await c.run()).toEqual(retiredCode)
    expect(startRegistration).not.toHaveBeenCalled()
    expect(signIn).not.toHaveBeenCalled()
    // Nothing more is asked for after the refusal.
    await Promise.resolve()
    expect(begin).toHaveBeenCalledTimes(1)
    c.dispose()
  })

  it('does not send a lost answer again', async () => {
    let retired = false
    const c = withRetired('register', () => retired)
    await c.prepare()
    signIn.mockRejectedValueOnce(
      Object.assign(new TypeError('Failed to fetch'), { name: 'TypeError' })
    )
    expect(await c.run()).toMatchObject({ failure: { kind: 'unknown' } })
    expect(signIn).toHaveBeenCalledTimes(1)
    retired = true
    expect(await c.run()).toEqual(retiredCode)
    expect(signIn).toHaveBeenCalledTimes(1)
    c.dispose()
  })

  it('a page that is not retired creates as before', async () => {
    const c = withRetired('register', () => false)
    await c.prepare()
    expect(await c.run()).toEqual({ ok: true, credentialId: 'x' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(signIn).toHaveBeenCalledTimes(1)
    c.dispose()
  })

  it('a sign-in with a passkey is unchanged', async () => {
    const c = withRetired('signIn', () => true)
    await c.prepare()
    expect(begin).toHaveBeenCalledTimes(1)
    expect(await c.run()).toEqual({ ok: true, credentialId: 'x' })
    expect(startAuthentication).toHaveBeenCalledTimes(1)
    await c.prepare()
    c.dispose()
  })

  it('the flow passes the check through to the ceremony', async () => {
    const { createPasskeyFlow } = await import('../../lib/passkey/flow')
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const flow = createPasskeyFlow('register', {
      convex: { mutation: vi.fn() },
      signIn,
      retired: () => true,
    })
    await expect(flow.prepare()).rejects.toMatchObject({
      data: { code: 'PAGE_RETIRED' },
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(await flow.run()).toEqual(retiredCode)
    expect(startRegistration).not.toHaveBeenCalled()
    flow.dispose()
  })
})

describe('creating on a page that holds a session', () => {
  const signedInCode = {
    ok: false,
    failure: { kind: 'refused', code: 'ALREADY_SIGNED_IN' },
  }
  const withSession = (
    kind: 'register' | 'signIn' | 'add',
    signedIn: () => boolean
  ) =>
    kind === 'add'
      ? createCeremony('add', {
          begin,
          finish: vi.fn(async () => ({ withAccount: true })),
          now: () => now,
          signedIn,
        })
      : createCeremony(kind, { begin, signIn, now: () => now, signedIn })

  it('opens no system sheet and sends nothing: the tap is refused as signed in', async () => {
    let signedIn = false
    const c = withSession('register', () => signedIn)
    await c.prepare()
    expect(c.hasFresh()).toBe(true)
    // A session arrives while the sheet stands open (another tab).
    signedIn = true
    expect(await c.run()).toEqual(signedInCode)
    expect(startRegistration).not.toHaveBeenCalled()
    expect(signIn).not.toHaveBeenCalled()
    // Signed out again: the held challenge makes the passkey.
    signedIn = false
    expect(await c.run()).toEqual({ ok: true, credentialId: 'x' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    c.dispose()
  })

  it('a sign-in with a passkey, and adding one, are unchanged', async () => {
    const signingIn = withSession('signIn', () => true)
    await signingIn.prepare()
    expect(await signingIn.run()).toEqual({ ok: true, credentialId: 'x' })
    expect(startAuthentication).toHaveBeenCalledTimes(1)
    signingIn.dispose()
    const adding = withSession('add', () => true)
    await adding.prepare()
    expect(await adding.run()).toEqual({ ok: true, credentialId: 'x' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    adding.dispose()
  })

  it('the flow reads the session stored in this browser by default', async () => {
    const { createPasskeyFlow } = await import('../../lib/passkey/flow')
    const { tokenKey } = await import('../../lib/payments/store')
    const { refreshKey } = await import('../../lib/auth/rejectedToken')
    const store = new Map<string, string>()
    vi.stubGlobal('window', {
      ...(globalThis.window as object),
      localStorage: { getItem: (k: string) => store.get(k) ?? null },
    })
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://backend.example.test')
    const key = tokenKey()!
    const payload = btoa(JSON.stringify({ sub: 'user|session' }))
    store.set(key, `x.${payload}.y`)
    store.set(refreshKey()!, 'refresh|session')
    const flow = createPasskeyFlow('register', {
      convex: { mutation: vi.fn() },
      signIn,
      beginRegistration: begin,
    })
    await flow.prepare()
    expect(await flow.run()).toEqual(signedInCode)
    expect(startRegistration).not.toHaveBeenCalled()
    expect(signIn).not.toHaveBeenCalled()
    flow.dispose()
    vi.unstubAllEnvs()
  })

  it('a session token stored with no refresh token is no session, whatever the page reads', async () => {
    const { signedInHere } = await import('../../lib/passkey/signedInHere')
    const { refreshKey } = await import('../../lib/auth/rejectedToken')
    const { paymentsStore, tokenKey } = await import('../../lib/payments/store')
    const store = new Map<string, string>()
    vi.stubGlobal('window', {
      ...(globalThis.window as object),
      localStorage: { getItem: (k: string) => store.get(k) ?? null },
    })
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://backend.example.test')
    const payload = btoa(JSON.stringify({ sub: 'user|session' }))
    // A token the server rejected: the auth library keeps it when it has
    // no refresh token, and the page is signed out.
    store.set(tokenKey()!, `x.${payload}.y`)
    expect(signedInHere()).toBe(false)
    store.set(refreshKey()!, 'refresh|session')
    expect(signedInHere()).toBe(true)
    // The page's sign-in state does not answer for it: a session another
    // tab just stored reads signed out here until the server confirms it.
    paymentsStore.setAuth('signed-out')
    expect(signedInHere()).toBe(true)
    paymentsStore.setAuth('signed-in')
    expect(signedInHere()).toBe(true)
    paymentsStore.setAuth('loading')
    expect(signedInHere()).toBe(true)
    vi.unstubAllEnvs()
  })
})

describe('adding a passkey (the add kind)', () => {
  const finish = vi.fn(async (_answer: unknown) => ({ withAccount: true }))
  beforeEach(() => {
    finish.mockReset()
    finish.mockResolvedValue({ withAccount: true })
  })
  const adding = (
    extra: { retired?: () => boolean; mayRenew?: () => boolean } = {}
  ) => createCeremony('add', { begin, finish, now: () => now, ...extra })

  it('finishes through its own finish, with the answer and its end, and never signs in', async () => {
    const c = adding()
    // A sign-in passed by mistake is never called.
    Object.assign(c, { signIn })
    await c.prepare()
    expect(await c.run()).toEqual({ ok: true, credentialId: 'x' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(startAuthentication).not.toHaveBeenCalled()
    expect(finish).toHaveBeenCalledTimes(1)
    expect(finish).toHaveBeenCalledWith({
      challengeId: 'c1',
      response: JSON.stringify({ id: 'x', rawId: 'x' }),
      credentialId: 'x',
      answerExpiresAt: now + 5 * 60_000,
    })
    expect(signIn).not.toHaveBeenCalled()
    c.dispose()
  })

  it('a refused finish is named by its code, and no challenge is fetched after a sent answer', async () => {
    const c = adding()
    await c.prepare()
    finish.mockRejectedValueOnce(
      Object.assign(new Error('x'), { data: { code: 'PASSKEY_NOT_VERIFIED' } })
    )
    expect(await c.run()).toEqual({
      ok: false,
      failure: { kind: 'refused', code: 'PASSKEY_NOT_VERIFIED' },
      credentialId: 'x',
    })
    await Promise.resolve()
    expect(begin).toHaveBeenCalledTimes(1)
    expect(signIn).not.toHaveBeenCalled()
    c.dispose()
  })

  it('a sheet error counts as cancelled only when the create step itself said not allowed', async () => {
    const c = adding()
    const wrapped = (name: string, code: string) =>
      new WebAuthnError({
        message: name,
        code,
        cause: Object.assign(new Error(name), { name }),
      })
    const raw = (name: string) => Object.assign(new Error(name), { name })
    const cases: [Error, unknown][] = [
      [
        wrapped('NotAllowedError', 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY'),
        { kind: 'cancelled' },
      ],
      [
        wrapped('NotSupportedError', 'ERROR_MALFORMED_PUBKEYCREDPARAMS'),
        { kind: 'unsupported' },
      ],
      [
        wrapped('AbortError', 'ERROR_CEREMONY_ABORTED'),
        { kind: 'refused', code: 'PASSKEY_FAILED' },
      ],
      [
        wrapped('NotAllowedError', 'ERROR_ANY_OTHER'),
        { kind: 'refused', code: 'PASSKEY_FAILED' },
      ],
      [raw('NotAllowedError'), { kind: 'refused', code: 'PASSKEY_FAILED' }],
      [raw('AbortError'), { kind: 'refused', code: 'PASSKEY_FAILED' }],
      [raw('NotSupportedError'), { kind: 'refused', code: 'PASSKEY_FAILED' }],
    ]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (const [error, failure] of cases) {
        await c.prepare()
        startRegistration.mockRejectedValueOnce(error)
        const ran = c.run()
        await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
        expect(await ran).toEqual({ ok: false, failure })
      }
    } finally {
      vi.useRealTimers()
    }
    expect(finish).not.toHaveBeenCalled()
    c.dispose()
  })

  it('a lost finish answer is not kept or sent again by the ceremony: the controller owns it', async () => {
    const c = adding()
    await c.prepare()
    finish.mockRejectedValueOnce(
      Object.assign(new TypeError('Failed to fetch'), { name: 'TypeError' })
    )
    const result = await c.run()
    expect(result).toMatchObject({ ok: false, credentialId: 'x' })
    expect(c.lostCredential()).toBeNull()
    expect(c.hasFresh()).toBe(false)
    expect(finish).toHaveBeenCalledTimes(1)
    c.dispose()
  })

  it('renews nothing while the controller holds renewals back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let may = false
      const c = adding({ mayRenew: () => may })
      await c.prepare()
      now += 5 * 60_000 - RENEW_BEFORE_MS
      await vi.advanceTimersByTimeAsync(5 * 60_000 - RENEW_BEFORE_MS)
      expect(begin).toHaveBeenCalledTimes(1)
      c.dispose()
      may = true
      const d = adding({ mayRenew: () => may })
      await d.prepare()
      expect(begin).toHaveBeenCalledTimes(2)
      now += 5 * 60_000 - RENEW_BEFORE_MS
      await vi.advanceTimersByTimeAsync(5 * 60_000 - RENEW_BEFORE_MS)
      expect(begin).toHaveBeenCalledTimes(3)
      d.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a closed sheet fetches the next challenge only when allowed', async () => {
    let may = false
    const c = adding({ mayRenew: () => may })
    await c.prepare()
    const closed = () =>
      new WebAuthnError({
        message: 'closed',
        code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
        cause: Object.assign(new Error('closed'), { name: 'NotAllowedError' }),
      })
    startRegistration.mockRejectedValueOnce(closed())
    expect(await c.run()).toEqual({ ok: false, failure: { kind: 'cancelled' } })
    expect(begin).toHaveBeenCalledTimes(1)
    may = true
    startRegistration.mockRejectedValueOnce(closed())
    await c.prepare()
    expect(await c.run()).toEqual({ ok: false, failure: { kind: 'cancelled' } })
    await Promise.resolve()
    expect(begin).toHaveBeenCalledTimes(3)
    expect(finish).not.toHaveBeenCalled()
    c.dispose()
  })
})

describe('a retired page, for both creating kinds', () => {
  const finish = vi.fn(async () => ({}))
  const make = (kind: 'register' | 'add', retired: () => boolean) =>
    kind === 'add'
      ? createCeremony('add', { begin, finish, now: () => now, retired })
      : createCeremony('register', { begin, signIn, now: () => now, retired })

  for (const kind of ['register', 'add'] as const) {
    it(`${kind}: no challenge is asked for`, async () => {
      const c = make(kind, () => true)
      await expect(c.prepare()).rejects.toMatchObject({
        data: { code: 'PAGE_RETIRED' },
      })
      expect(begin).not.toHaveBeenCalled()
      c.dispose()
    })

    it(`${kind}: with a challenge held from before, no system sheet opens and nothing is sent`, async () => {
      let retired = false
      const c = make(kind, () => retired)
      await c.prepare()
      expect(c.hasFresh()).toBe(true)
      retired = true
      // The held challenge is no longer fresh: a screen asks again.
      expect(c.hasFresh()).toBe(false)
      expect(await c.run()).toEqual({
        ok: false,
        failure: { kind: 'refused', code: 'PAGE_RETIRED' },
      })
      expect(startRegistration).not.toHaveBeenCalled()
      expect(signIn).not.toHaveBeenCalled()
      expect(finish).not.toHaveBeenCalled()
      expect(begin).toHaveBeenCalledTimes(1)
      c.dispose()
    })
  }
})

describe('the passkey flow without React (lib/passkey/flow.ts)', () => {
  it('creating: fetches the challenge through the site route and marks the session signed in only on success', async () => {
    const { createPasskeyFlow } = await import('../../lib/passkey/flow')
    const { signInSession } = await import('../../lib/auth/session')
    const { api } = await import('../../convex/_generated/api')
    signInSession.settle()
    // The flow keeps real time: a challenge good for five minutes from now.
    const mutation = vi.fn()
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => ({
      json: async () => ({
        ok: true,
        begun: {
          challengeId: `f${++issued}`,
          expiresAt: Date.now() + 5 * 60_000,
          options: { challenge: `fch${issued}` },
        },
      }),
    }))
    vi.stubGlobal('fetch', fetch)
    const flow = createPasskeyFlow('register', {
      convex: { mutation },
      signIn,
    })
    await flow.prepare()
    expect(fetch).toHaveBeenCalledWith('/api/passkey/registration', {
      method: 'POST',
      credentials: 'same-origin',
    })
    expect(mutation).not.toHaveBeenCalled()
    void api
    // A cancelled run: not signed in, and the next challenge is fetched.
    startRegistration.mockRejectedValueOnce(
      Object.assign(new Error('x'), { name: 'NotAllowedError' })
    )
    expect(await flow.run()).toEqual({
      ok: false,
      failure: { kind: 'cancelled' },
    })
    expect(signInSession.confirmingSince()).toBeNull()
    await vi.waitFor(() => expect(flow.hasFresh()).toBe(true))
    expect(fetch).toHaveBeenCalledTimes(2)

    const run = flow.run()
    expect(startRegistration).toHaveBeenCalledTimes(2)
    expect(flow.run()).toBeNull()
    expect(await run).toEqual({ ok: true, credentialId: 'x' })
    expect(signInSession.confirmingSince()).not.toBeNull()
    // Signed in: no next challenge is asked of the route.
    await new Promise((r) => setTimeout(r, 20))
    expect(fetch).toHaveBeenCalledTimes(2)
    signInSession.settle()
    flow.dispose()
  })

  it('creating: a refusal from the route reads as the server refusal it is', async () => {
    const { beginRegistrationHere } = await import('../../lib/passkey/flow')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        json: async () => ({ ok: false, code: 'PASSKEY_UNAVAILABLE' }),
      }))
    )
    const error = await beginRegistrationHere('x').catch((e: unknown) => e)
    expect(failureOf(error)).toEqual({
      kind: 'refused',
      code: 'PASSKEY_UNAVAILABLE',
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        json: async () => {
          throw new Error('not JSON')
        },
      }))
    )
    const broken = await beginRegistrationHere('x').catch((e: unknown) => e)
    expect(failureOf(broken)).toEqual({
      kind: 'refused',
      code: 'PASSKEY_FAILED',
    })
  })

  it('signing in with the passkey just made asks for that passkey only', async () => {
    const { createPasskeyFlow } = await import('../../lib/passkey/flow')
    const { api } = await import('../../convex/_generated/api')
    const mutation = vi.fn(async () => ({
      challengeId: 's1',
      expiresAt: Date.now() + 5 * 60_000,
      options: { challenge: 'sch1' },
    }))
    const flow = createPasskeyFlow('signIn', {
      convex: { mutation },
      signIn,
      credentialId: 'made-1',
    })
    await flow.prepare()
    expect(mutation).toHaveBeenCalledWith(api.passkeys.beginSignIn, {
      origin: 'http://localhost:4505',
      credentialId: 'made-1',
    })
    flow.dispose()
  })

  it('reports the passkey just made through the flow after a lost answer', async () => {
    const { createPasskeyFlow } = await import('../../lib/passkey/flow')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        json: async () => ({
          ok: true,
          begun: {
            challengeId: 'f1',
            expiresAt: Date.now() + 5 * 60_000,
            options: { challenge: 'fch1' },
          },
        }),
      }))
    )
    signIn.mockRejectedValueOnce(
      Object.assign(new TypeError('Failed to fetch'), { name: 'TypeError' })
    )
    const flow = createPasskeyFlow('register', {
      convex: { mutation: vi.fn() },
      signIn,
    })
    await flow.prepare()
    expect(flow.lostCredential()).toBeNull()
    expect(await flow.run()).toEqual({
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'x',
    })
    expect(flow.lostCredential()).toBe('x')
    flow.dispose()
  })
})

/**
 * A store in memory, as a tab's session store would keep it. A kept passkey
 * given here has an answer whose challenge ended long ago, unless `until`.
 */
function memoryStore(
  start: string | null = null,
  until = 1,
  challengeId: string | null = null
) {
  type Kept = {
    credentialId: string
    answerExpiresAt: number
    challengeId: string | null
  }
  let kept: Kept | null = start
    ? { credentialId: start, answerExpiresAt: until, challengeId }
    : null
  return {
    read: vi.fn(() => kept),
    write: vi.fn((next: Kept) => {
      kept = next
    }),
    clear: vi.fn(() => {
      kept = null
    }),
    held: () => kept?.credentialId ?? null,
    until: () => kept?.answerExpiresAt ?? null,
  }
}

describe('the lost passkey across a reload', () => {
  const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
  const lostError = () =>
    Object.assign(new TypeError('Failed to fetch'), { name: 'TypeError' })

  it('keeps the lost passkey; a new ceremony after a reload makes none and offers it', async () => {
    startRegistration.mockResolvedValue({ id: ID, rawId: ID })
    const store = memoryStore()
    const first = createCeremony('register', {
      begin,
      signIn,
      now: () => now,
      lost: store,
    })
    await first.prepare()
    signIn.mockRejectedValueOnce(lostError())
    await first.run()
    expect(store.held()).toBe(ID)
    // With the end of the lost answer's challenge, never the answer.
    expect(store.until()).toBe(now + 5 * 60_000)
    expect(JSON.stringify(store.write.mock.calls)).not.toContain('response')
    first.dispose()

    // The reload: a new ceremony on the same store.
    begin.mockClear()
    const again = createCeremony('register', {
      begin,
      signIn,
      now: () => now,
      lost: store,
    })
    expect(again.lostCredential()).toBe(ID)
    expect(again.hasFresh()).toBe(true)
    await again.prepare()
    expect(begin).not.toHaveBeenCalled()
    expect(await again.run()).toEqual({
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: ID,
    })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(signIn).toHaveBeenCalledTimes(1)
    again.dispose()
  })

  it('clears it when the answer makes the account, or is refused', async () => {
    startRegistration.mockResolvedValue({ id: ID, rawId: ID })
    const made = memoryStore()
    const c = createCeremony('register', {
      begin,
      signIn,
      now: () => now,
      lost: made,
    })
    await c.prepare()
    signIn.mockRejectedValueOnce(lostError())
    await c.run()
    expect(made.held()).toBe(ID)
    expect(await c.run()).toEqual({ ok: true, credentialId: ID })
    expect(made.held()).toBeNull()
    c.dispose()

    const refused = memoryStore()
    const d = createCeremony('register', {
      begin,
      signIn,
      now: () => now,
      lost: refused,
    })
    await d.prepare()
    signIn.mockRejectedValueOnce(lostError())
    signIn.mockRejectedValueOnce(
      Object.assign(new Error('x'), {
        data: { code: 'ACCOUNTS_PAUSED', message: 'x' },
      })
    )
    await d.run()
    expect(refused.held()).toBe(ID)
    await d.run()
    expect(refused.held()).toBeNull()
    d.dispose()
  })

  it('an answer on a page that loads afresh as the new account: nothing is kept as lost, no next challenge is fetched, and the run rejects so nothing goes on', async () => {
    startRegistration.mockResolvedValue({ id: ID, rawId: ID })
    const store = memoryStore()
    const c = createCeremony('register', {
      begin,
      signIn,
      now: () => now,
      lost: store,
    })
    await c.prepare()
    begin.mockClear()
    const moved = Object.assign(new Error('moved'), { name: 'AccountMoved' })
    signIn.mockRejectedValueOnce(moved)
    await expect(c.run()).rejects.toBe(moved)
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(begin).not.toHaveBeenCalled()
    expect(store.write).not.toHaveBeenCalled()
    expect(store.held()).toBeNull()
    expect(c.lostCredential()).toBeNull()
    c.dispose()
  })

  it('a sign-in whose page moved fetches no next challenge', async () => {
    startAuthentication.mockResolvedValue({ id: ID, rawId: ID })
    const c = createCeremony('signIn', {
      begin,
      signIn,
      now: () => now,
    })
    await c.prepare()
    begin.mockClear()
    const moved = Object.assign(new Error('moved'), { name: 'AccountMoved' })
    signIn.mockRejectedValueOnce(moved)
    const result = await c.run()
    expect(result?.ok).toBe(false)
    expect(begin).not.toHaveBeenCalled()
    c.dispose()
  })

  it("keeps the answer's expiry when the resend finds the challenge used", async () => {
    startRegistration.mockResolvedValue({ id: ID, rawId: ID })
    const store = memoryStore()
    const c = createCeremony('register', {
      begin,
      signIn,
      now: () => now,
      lost: store,
    })
    await c.prepare()
    signIn.mockRejectedValueOnce(lostError())
    signIn.mockRejectedValueOnce(
      Object.assign(new Error('x'), {
        data: { code: 'CHALLENGE_USED', message: 'x' },
      })
    )
    await c.run()
    store.write.mockClear()
    await c.run()
    expect(store.write).toHaveBeenCalledWith({
      credentialId: ID,
      answerExpiresAt: now + 5 * 60_000,
      challengeId: 'c1',
    })
    c.dispose()
  })

  it('a sign-in ceremony never reads or writes it', async () => {
    const store = memoryStore(ID)
    const c = createCeremony('signIn', {
      begin,
      signIn,
      now: () => now,
      lost: store,
    })
    expect(c.lostCredential()).toBeNull()
    await c.prepare()
    signIn.mockRejectedValueOnce(lostError())
    await c.run()
    expect(store.read).not.toHaveBeenCalled()
    expect(store.write).not.toHaveBeenCalled()
    expect(store.clear).not.toHaveBeenCalled()
    c.dispose()
  })

  it("keeps the end by this page's clock, whatever the server's clock says", async () => {
    startRegistration.mockResolvedValue({ id: ID, rawId: ID })
    const store = memoryStore()
    // The server's clock is two minutes behind this page's.
    const skewed = vi.fn(async () => ({
      challengeId: 'c-skew',
      expiresAt: now - 2 * 60_000 + 5 * 60_000,
      options: { challenge: 'chs' } as never,
    }))
    const c = createCeremony('register', {
      begin: skewed,
      signIn,
      now: () => now,
      lost: store,
    })
    const fetchedAt = now
    await c.prepare()
    // The tap comes later; the end counts from when the challenge arrived.
    const saved = now
    now += 20_000
    try {
      signIn.mockRejectedValueOnce(lostError())
      await c.run()
      expect(store.until()).toBe(fetchedAt + 5 * 60_000)
    } finally {
      now = saved
      c.dispose()
    }
  })

  it('does not poll every second or refuse a tap when the phone clock is 12 minutes ahead of the server', async () => {
    vi.useFakeTimers()
    const start = now
    const serverAheadOffset = -12 * 60_000
    let count = 0
    const fastClockBegin = vi.fn(async () => ({
      challengeId: `c-fast-${++count}`,
      // Server clock is 12 min behind the phone: raw expiresAt is already 7 min in the past!
      expiresAt: now + serverAheadOffset + 5 * 60_000,
      options: { challenge: `ch-fast-${count}` } as never,
    }))
    const c = createCeremony('register', {
      begin: fastClockBegin,
      signIn,
      now: () => now,
      lost: memoryStore(),
    })
    try {
      await c.prepare()
      expect(fastClockBegin).toHaveBeenCalledTimes(1)
      // Advance 10 s: without endsHere, schedule() loops every 1 s (10+ fetches!).
      for (let i = 0; i < 10; i++) {
        now += 1_000
        await vi.advanceTimersByTimeAsync(1_000)
      }
      expect(fastClockBegin).toHaveBeenCalledTimes(1)
      // A tap uses the held challenge immediately without re-fetching.
      startRegistration.mockResolvedValueOnce({ id: ID, rawId: ID })
      signIn.mockResolvedValueOnce({ signingIn: true })
      const res = await c.run()
      expect(res).toEqual({ ok: true, credentialId: ID })
      expect(fastClockBegin).toHaveBeenCalledTimes(1)
      // And after 4 min 30 s (RENEW_BEFORE_MS = 60 s), it renews once on schedule.
      const c2 = createCeremony('signIn', {
        begin: fastClockBegin,
        signIn,
        now: () => now,
      })
      try {
        await c2.prepare()
        expect(fastClockBegin).toHaveBeenCalledTimes(2)
        now += 4 * 60_000 + 5_000
        await vi.advanceTimersByTimeAsync(4 * 60_000 + 5_000)
        expect(fastClockBegin).toHaveBeenCalledTimes(3)
      } finally {
        c2.dispose()
      }
    } finally {
      now = start
      c.dispose()
      vi.useRealTimers()
    }
  })

  it('renews on local lifetime and resends a lost answer by local clock when the phone clock is 12 minutes behind or ahead', async () => {
    vi.useFakeTimers()
    const start = now
    let count = 0
    // Phone clock 12 min ahead: raw expiresAt is already past, yet resend within 20 s must still run.
    const fastBegin = vi.fn(async () => ({
      challengeId: `c-resend-${++count}`,
      expiresAt: now - 12 * 60_000 + 5 * 60_000,
      options: { challenge: `ch-resend-${count}` } as never,
    }))
    const c = createCeremony('register', {
      begin: fastBegin,
      signIn,
      now: () => now,
      lost: memoryStore(),
    })
    try {
      await c.prepare()
      startRegistration.mockResolvedValueOnce({ id: ID, rawId: ID })
      signIn.mockRejectedValueOnce(lostError())
      const first = await c.run()
      expect(first?.ok).toBe(false)
      now += 20_000
      signIn.mockResolvedValueOnce({ signingIn: true })
      const second = await c.run()
      expect(second).toEqual({ ok: true, credentialId: ID })
      expect(startRegistration).toHaveBeenCalledTimes(1)
    } finally {
      now = start
      c.dispose()
      vi.useRealTimers()
    }
  })

  it('uses started + life for renewal and arrival + life for answerExpiresAt when begin() takes 12 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const start = now
    const store = memoryStore()
    let count = 0
    const slowBegin = vi.fn(async () => {
      if (count === 0) now += 12_000
      return {
        challengeId: `c-12s-${++count}`,
        expiresAt: now + 5 * 60_000,
        options: { challenge: `ch-12s-${count}` } as never,
      }
    })
    const c = createCeremony('register', {
      begin: slowBegin,
      signIn,
      now: () => now,
      lost: store,
    })
    const finishAdd = vi.fn(async () => ({}))
    try {
      const startedAt = now
      await c.prepare()
      const arrivedAt = now
      expect(arrivedAt - startedAt).toBe(12_000)

      // Lost register answer keeps arrival + life (latest possible end).
      startRegistration.mockResolvedValueOnce({ id: ID, rawId: ID })
      signIn.mockRejectedValueOnce(lostError())
      const lostRes = await c.run()
      expect(lostRes?.ok).toBe(false)
      expect(store.until()).toBe(arrivedAt + 5 * 60_000)

      // Add ceremony also passes arrival + life to finish({ answerExpiresAt }).
      let addCount = 0
      const slowAddBegin = vi.fn(async () => {
        if (addCount === 0) now += 12_000
        return {
          challengeId: `a-12s-${++addCount}`,
          expiresAt: now + 5 * 60_000,
          options: { challenge: `ach-12s-${addCount}` } as never,
        }
      })
      const cAdd = createCeremony('add', {
        begin: slowAddBegin,
        finish: finishAdd,
        now: () => now,
      })
      try {
        await cAdd.prepare()
        const addArrivedAt = now
        startRegistration.mockResolvedValueOnce({ id: ID, rawId: ID })
        await cAdd.run()
        expect(finishAdd).toHaveBeenCalledWith(
          expect.objectContaining({
            answerExpiresAt: addArrivedAt + 5 * 60_000,
          })
        )
      } finally {
        cAdd.dispose()
      }

      // Renewal is scheduled from `started` (earliest end: 4 min - 12 s after arrival).
      const start2 = now
      let count2 = 0
      const slowSignInBegin = vi.fn(async () => {
        if (count2 === 0) now += 12_000
        return {
          challengeId: `s-12s-${++count2}`,
          expiresAt: now + 5 * 60_000,
          options: { challenge: `sch-12s-${count2}` } as never,
        }
      })
      const c2 = createCeremony('signIn', {
        begin: slowSignInBegin,
        signIn,
        now: () => now,
      })
      try {
        await c2.prepare()
        expect(now - start2).toBe(12_000)
        expect(slowSignInBegin).toHaveBeenCalledTimes(1)
        now += 4 * 60_000 - 12_000 - 1
        await vi.advanceTimersByTimeAsync(4 * 60_000 - 12_000 - 1)
        expect(slowSignInBegin).toHaveBeenCalledTimes(1)
        now += 1
        await vi.advanceTimersByTimeAsync(1)
        expect(slowSignInBegin).toHaveBeenCalledTimes(2)
      } finally {
        c2.dispose()
      }
    } finally {
      now = start
      c.dispose()
      vi.useRealTimers()
    }
  })

  it("starts over only on the bound sign-in's answer that this passkey made no account", async () => {
    const store = memoryStore(ID, now - 10 * 60_000)
    const c = createCeremony('register', {
      begin,
      signIn,
      now: () => now,
      lost: store,
    })
    const refused = (code: string) => ({
      ok: false as const,
      failure: { kind: 'refused' as const, code },
      credentialId: ID,
    })
    // Long after the end, without that answer, nothing is forgotten: the
    // lost answer may have made the account.
    for (const answer of [
      { ok: true as const, credentialId: ID },
      { ok: false as const, failure: { kind: 'cancelled' as const } },
      refused('PASSKEY_NOT_RECOGNIZED'),
      { ...refused('PASSKEY_NO_ACCOUNT'), notYet: true as const, retryAt: 1 },
      {
        ...refused('PASSKEY_NO_ACCOUNT'),
        noAccount: true as const,
        credentialId: 'BBBBBBBBBBBBBBBBBBBBBB',
      },
    ]) {
      expect(c.forgetLost(answer)).toBe(false)
      expect(store.held()).toBe(ID)
      expect(c.lostCredential()).toBe(ID)
    }
    expect(
      c.forgetLost({ ...refused('PASSKEY_NO_ACCOUNT'), noAccount: true })
    ).toBe(true)
    expect(store.held()).toBeNull()
    expect(c.lostPasskey()).toBeNull()
    c.dispose()
  })

  describe('a renewal timer that fires before its time', () => {
    const DUE = 5 * 60_000 - RENEW_BEFORE_MS
    let saved = 0
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      saved = now
    })
    afterEach(() => {
      now = saved
      vi.useRealTimers()
    })
    /** The timers run `ms`, while the page's clock is `early` ms behind. */
    const pass = async (ms: number, early = 0) => {
      now += ms - early
      await vi.advanceTimersByTimeAsync(ms)
    }

    it.each([1, 3, 250])(
      '%i ms early: one challenge is asked for, once it is due',
      async (early) => {
        const c = ceremony('signIn')
        await c.prepare()
        await pass(DUE, early)
        expect(begin).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(1)
        await pass(early)
        expect(begin).toHaveBeenCalledTimes(2)
        // The old challenge has ended; the new one takes the tap.
        await pass(RENEW_BEFORE_MS)
        expect(begin).toHaveBeenCalledTimes(2)
        expect(c.hasFresh()).toBe(true)
        expect(c.run()).not.toBeNull()
        c.dispose()
      }
    )

    it.each([0, 1])(
      'asks for 15 renewals in an hour with every timer %i ms early',
      async (early) => {
        const c = ceremony('signIn')
        await c.prepare()
        for (let i = 0; i < 15; i++) {
          await pass(DUE - 1)
          await pass(1, early)
          await pass(early)
        }
        expect(begin).toHaveBeenCalledTimes(1 + 15)
        expect(vi.getTimerCount()).toBe(1)
        c.dispose()
      }
    )

    it('a challenge already due when it arrives is renewed after a second, not at once', async () => {
      // The device's clock jumped forward while the request was in flight.
      let first = true
      const slowBegin = vi.fn(async () => {
        if (first) {
          first = false
          now += DUE + 10_000
        }
        return {
          challengeId: `c-late-${++issued}`,
          expiresAt: now + 5 * 60_000,
          options: { challenge: `ch-late-${issued}` } as never,
        }
      })
      const c = createCeremony('signIn', {
        begin: slowBegin,
        signIn,
        now: () => now,
      })
      await c.prepare()
      await pass(999)
      expect(slowBegin).toHaveBeenCalledTimes(1)
      await pass(1)
      expect(slowBegin).toHaveBeenCalledTimes(2)
      c.dispose()
    })

    it('then the page is hidden when it is due: none is asked for', async () => {
      let visibility = 'visible'
      vi.stubGlobal('document', {
        get visibilityState() {
          return visibility
        },
      })
      const c = ceremony('signIn')
      await c.prepare()
      await pass(DUE, 1)
      visibility = 'hidden'
      await pass(60 * 60_000)
      expect(begin).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
      c.dispose()
    })

    it('then the screen closes: none is asked for, and no timer is left', async () => {
      const c = ceremony('signIn')
      await c.prepare()
      await pass(DUE, 1)
      c.dispose()
      expect(vi.getTimerCount()).toBe(0)
      await pass(60 * 60_000)
      expect(begin).toHaveBeenCalledTimes(1)
    })

    it('then the challenge is used: only the next one is renewed', async () => {
      const c = ceremony('signIn')
      await c.prepare()
      await pass(DUE, 250)
      startAuthentication.mockRejectedValueOnce(
        Object.assign(new Error('closed'), { name: 'NotAllowedError' })
      )
      const ran = c.run()
      await pass(0)
      await pass(PROMPT_SEEN_MS)
      expect((await ran)?.ok).toBe(false)
      expect(begin).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(1)
      await pass(DUE - PROMPT_SEEN_MS - 1)
      expect(begin).toHaveBeenCalledTimes(2)
      await pass(1)
      expect(begin).toHaveBeenCalledTimes(3)
      c.dispose()
    })

    it('then an answer is lost: none is asked for', async () => {
      const c = ceremony()
      await c.prepare()
      await pass(DUE, 250)
      signIn.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      expect(await c.run()).toMatchObject({ failure: { kind: 'unknown' } })
      await pass(60 * 60_000)
      expect(begin).toHaveBeenCalledTimes(1)
      c.dispose()
    })
  })

  it('renews no challenge while the page is hidden; a shown page renews', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let visibility = 'hidden'
    vi.stubGlobal('document', {
      get visibilityState() {
        return visibility
      },
    })
    const saved = now
    // The page's clock moves with the timers.
    const pass = async (ms: number) => {
      now += ms
      await vi.advanceTimersByTimeAsync(ms)
    }
    try {
      const c = createCeremony('register', {
        begin,
        signIn,
        now: () => now,
      })
      await c.prepare()
      expect(begin).toHaveBeenCalledTimes(1)
      await pass(5 * 60_000)
      expect(begin).toHaveBeenCalledTimes(1)
      c.dispose()
      visibility = 'visible'
      const d = createCeremony('register', {
        begin,
        signIn,
        now: () => now,
      })
      await d.prepare()
      expect(begin).toHaveBeenCalledTimes(2)
      await pass(5 * 60_000)
      expect(begin).toHaveBeenCalledTimes(3)
      d.dispose()
    } finally {
      now = saved
      vi.useRealTimers()
    }
  })

  it('gives the creating flow its record, for the bound sign-in', () => {
    const store = memoryStore(ID, now + 1_000)
    const c = createCeremony('register', {
      begin,
      signIn,
      now: () => now,
      lost: store,
    })
    expect(c.lostPasskey()).toEqual({
      credentialId: ID,
      answerExpiresAt: now + 1_000,
      challengeId: null,
    })
    c.dispose()
  })

  it('forgetLost lets the next tap make a new passkey, with a new challenge', async () => {
    const store = memoryStore(ID)
    const c = createCeremony('register', {
      begin,
      signIn,
      now: () => now,
      lost: store,
    })
    expect(begin).not.toHaveBeenCalled()
    c.forgetLost({
      ok: false,
      failure: { kind: 'refused', code: 'PASSKEY_NO_ACCOUNT' },
      credentialId: ID,
      noAccount: true,
    })
    expect(store.held()).toBeNull()
    expect(c.lostCredential()).toBeNull()
    // It fetches the next challenge itself, so the next tap can use it.
    expect(begin).toHaveBeenCalledTimes(1)
    await new Promise((r) => setTimeout(r, 0))
    expect(c.hasFresh()).toBe(true)
    expect(await c.run()).toEqual({ ok: true, credentialId: 'x' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    c.dispose()
  })

  describe('the sign-in bound to it', () => {
    const notRecognized = () =>
      Object.assign(new Error('x'), {
        data: { code: 'PASSKEY_NO_ACCOUNT', message: 'x' },
      })
    async function bound(
      store: ReturnType<typeof memoryStore>,
      answerId = ID,
      at?: number
    ) {
      const { createPasskeyFlow } = await import('../../lib/passkey/flow')
      startAuthentication.mockResolvedValue({ id: answerId, rawId: answerId })
      const flow = createPasskeyFlow('signIn', {
        convex: {
          mutation: vi.fn(async () => ({
            challengeId: 's1',
            expiresAt: Date.now() + 5 * 60_000,
            options: { challenge: 'sch1' },
          })),
        },
        signIn,
        credentialId: ID,
        lost: store,
        ...(at === undefined ? {} : { now: () => at }),
      })
      await flow.prepare()
      return flow
    }

    it('not recognized while the lost answer may still arrive: not yet, and it is kept', async () => {
      const { LATE_ANSWER_MARGIN_MS } =
        await import('../../lib/passkey/lostPasskey')
      expect(LATE_ANSWER_MARGIN_MS).toBe(60_000)
      const ends = 1_800_000_000_000
      const retryAt = ends + LATE_ANSWER_MARGIN_MS
      const store = memoryStore(ID, ends)
      const early = await bound(store, ID, retryAt - 1)
      signIn.mockRejectedValueOnce(notRecognized())
      expect(await early.run()).toEqual({
        ok: false,
        failure: { kind: 'refused', code: 'PASSKEY_NO_ACCOUNT' },
        credentialId: ID,
        notYet: true,
        retryAt,
      })
      expect(store.held()).toBe(ID)
      early.dispose()
      // From then on, it made no account here.
      const late = await bound(store, ID, retryAt)
      signIn.mockRejectedValueOnce(notRecognized())
      const r = await late.run()
      expect(r && !r.ok && r.noAccount).toBe(true)
      expect(r && !r.ok && r.notYet).toBeFalsy()
      expect(store.held()).toBeNull()
      late.dispose()
    })

    it("another passkey's kept answer is not used for this one, and is left as it is", async () => {
      const other = 'BBBBBBBBBBBBBBBBBBBBBB'
      const at = 1_800_000_000_000
      const store = memoryStore(other, at + 60_000)
      const flow = await bound(store, ID, at)
      signIn.mockRejectedValueOnce(notRecognized())
      const r = await flow.run()
      // Nothing is known of this one: a whole challenge life from now.
      expect(r && !r.ok && r.retryAt).toBe(at + 5 * 60_000 + 60_000)
      expect(store.held()).toBe(other)
      flow.dispose()
    })

    it('with nothing kept (storage blocked): not yet for a challenge life from the first answer, then no account', async () => {
      const store = memoryStore()
      let at = 1_800_000_000_000
      const { createPasskeyFlow } = await import('../../lib/passkey/flow')
      startAuthentication.mockResolvedValue({ id: ID, rawId: ID })
      const flow = createPasskeyFlow('signIn', {
        convex: {
          mutation: vi.fn(async () => ({
            challengeId: 's1',
            expiresAt: Date.now() + 5 * 60_000,
            options: { challenge: 'sch1' },
          })),
        },
        signIn,
        credentialId: ID,
        lost: store,
        now: () => at,
      })
      await flow.prepare()
      const retryAt = at + 5 * 60_000 + 60_000
      signIn.mockRejectedValueOnce(notRecognized())
      expect(await flow.run()).toMatchObject({ notYet: true, retryAt })
      at = retryAt - 1
      await flow.prepare()
      signIn.mockRejectedValueOnce(notRecognized())
      // Counted from the first answer, not from each one.
      expect(await flow.run()).toMatchObject({ notYet: true, retryAt })
      at = retryAt
      await flow.prepare()
      signIn.mockRejectedValueOnce(notRecognized())
      const r = await flow.run()
      expect(r && !r.ok && r.noAccount).toBe(true)
      flow.dispose()
    })

    it('never uses a record the creating flow gives for another passkey', async () => {
      const store = memoryStore()
      const at = 1_800_000_000_000
      const { createPasskeyFlow } = await import('../../lib/passkey/flow')
      startAuthentication.mockResolvedValue({ id: ID, rawId: ID })
      const flow = createPasskeyFlow('signIn', {
        convex: {
          mutation: vi.fn(async () => ({
            challengeId: 's1',
            expiresAt: Date.now() + 5 * 60_000,
            options: { challenge: 'sch1' },
          })),
        },
        signIn,
        credentialId: ID,
        lost: store,
        kept: {
          credentialId: 'BBBBBBBBBBBBBBBBBBBBBB',
          answerExpiresAt: at - 10 * 60_000,
          challengeId: null,
        },
        now: () => at,
      })
      await flow.prepare()
      signIn.mockRejectedValueOnce(notRecognized())
      expect(await flow.run()).toMatchObject({
        notYet: true,
        retryAt: at + 5 * 60_000 + 60_000,
      })
      flow.dispose()
    })

    it("uses the creating flow's own record when nothing is stored", async () => {
      const store = memoryStore()
      const at = 1_800_000_000_000
      const { createPasskeyFlow } = await import('../../lib/passkey/flow')
      startAuthentication.mockResolvedValue({ id: ID, rawId: ID })
      const flow = createPasskeyFlow('signIn', {
        convex: {
          mutation: vi.fn(async () => ({
            challengeId: 's1',
            expiresAt: Date.now() + 5 * 60_000,
            options: { challenge: 'sch1' },
          })),
        },
        signIn,
        credentialId: ID,
        lost: store,
        kept: {
          credentialId: ID,
          answerExpiresAt: at + 30_000,
          challengeId: null,
        },
        now: () => at,
      })
      await flow.prepare()
      signIn.mockRejectedValueOnce(notRecognized())
      expect(await flow.run()).toMatchObject({
        notYet: true,
        retryAt: at + 30_000 + 60_000,
      })
      flow.dispose()
    })

    it('a failed check on a passkey that has an account never reads as no account', async () => {
      const store = memoryStore(ID)
      const flow = await bound(store)
      signIn.mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          data: { code: 'PASSKEY_NOT_RECOGNIZED', message: 'x' },
        })
      )
      const r = await flow.run()
      expect(r && !r.ok && (r.noAccount || r.notYet)).toBeFalsy()
      expect(store.held()).toBe(ID)
      flow.dispose()
    })

    it('not recognized: that passkey made no account here, and is forgotten', async () => {
      const store = memoryStore(ID)
      const flow = await bound(store)
      signIn.mockRejectedValueOnce(notRecognized())
      expect(await flow.run()).toEqual({
        ok: false,
        failure: { kind: 'refused', code: 'PASSKEY_NO_ACCOUNT' },
        credentialId: ID,
        noAccount: true,
      })
      expect(store.held()).toBeNull()
      flow.dispose()
    })

    it('signed in: the passkey is no longer lost', async () => {
      const store = memoryStore(ID)
      const flow = await bound(store)
      expect(await flow.run()).toEqual({ ok: true, credentialId: ID })
      expect(store.held()).toBeNull()
      flow.dispose()
    })

    it('another refusal, or an answer from another passkey, keeps it', async () => {
      const store = memoryStore(ID)
      const flow = await bound(store)
      signIn.mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          data: { code: 'RATE_LIMITED', message: 'x' },
        })
      )
      const r = await flow.run()
      expect(r && !r.ok && r.noAccount).toBeFalsy()
      expect(store.held()).toBe(ID)
      flow.dispose()

      const other = await bound(store, 'BBBBBBBBBBBBBBBBBBBBBB')
      signIn.mockRejectedValueOnce(notRecognized())
      const s = await other.run()
      expect(s && !s.ok && s.noAccount).toBeFalsy()
      expect(store.held()).toBe(ID)
      other.dispose()
    })
  })
})

describe('asking the server what became of a lost passkey', () => {
  const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
  const CH = 'k57abcdefabcdefabcdefabcdef0002'
  async function registerFlow(
    store: ReturnType<typeof memoryStore>,
    answer: unknown = { outcome: 'none' }
  ) {
    const { createPasskeyFlow } = await import('../../lib/passkey/flow')
    const { api } = await import('../../convex/_generated/api')
    const mutation = vi.fn(async () => answer)
    const flow = createPasskeyFlow('register', {
      convex: { mutation },
      signIn,
      lost: store,
    })
    return { flow, mutation, api }
  }

  it('asks with the kept challenge and passkey, and gives the answer with the passkey', async () => {
    const { flow, mutation, api } = await registerFlow(memoryStore(ID, 1, CH), {
      outcome: 'wait',
      retryInMs: 5_000,
    })
    expect(await flow.checkLost()).toEqual({
      credentialId: ID,
      outcome: 'wait',
      retryInMs: 5_000,
    })
    expect(mutation).toHaveBeenCalledWith(api.passkeys.lostPasskeyOutcome, {
      challengeId: CH,
      credentialId: ID,
    })
    flow.dispose()
  })

  it('cannot tell without the challenge, and has nothing to ask with no lost passkey', async () => {
    const a = await registerFlow(memoryStore(ID, 1, null))
    expect(await a.flow.checkLost()).toEqual({
      credentialId: ID,
      outcome: 'unknown',
    })
    expect(a.mutation).not.toHaveBeenCalled()
    a.flow.dispose()
    const b = await registerFlow(memoryStore())
    expect(await b.flow.checkLost()).toBeNull()
    b.flow.dispose()
  })

  it("forgets the lost passkey on the server's none for it, and on nothing else", async () => {
    const store = memoryStore(ID, 1, CH)
    const { flow } = await registerFlow(store)
    for (const answer of [
      { credentialId: ID, outcome: 'account' as const },
      { credentialId: ID, outcome: 'wait' as const, retryInMs: 1 },
      { credentialId: ID, outcome: 'unknown' as const },
      { credentialId: 'BBBBBBBBBBBBBBBBBBBBBB', outcome: 'none' as const },
    ]) {
      expect(flow.forgetLost(answer)).toBe(false)
      expect(store.held()).toBe(ID)
    }
    expect(flow.forgetLost({ credentialId: ID, outcome: 'none' })).toBe(true)
    expect(store.held()).toBeNull()
    flow.dispose()
  })

  it('keeps the challenge id across a reload, and drops one that is not an id', async () => {
    const { sessionLostStore } = await import('../../lib/passkey/lostPasskey')
    const map = new Map<string, string>()
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    }
    const at = 1_800_000_000_000
    const store = sessionLostStore(storage, () => at)
    store.write({ credentialId: ID, answerExpiresAt: at, challengeId: CH })
    expect(store.read()?.challengeId).toBe(CH)
    store.write({
      credentialId: ID,
      answerExpiresAt: at,
      challengeId: 'Not An Id!',
    })
    // Not written, and not read back from a record a script wrote.
    expect(map.get('quilltip:passkey:lost')).not.toContain('Not An Id!')
    expect(store.read()).toEqual({
      credentialId: ID,
      answerExpiresAt: at,
      challengeId: null,
    })
    map.set(
      'quilltip:passkey:lost',
      JSON.stringify({ id: ID, until: at, at, c: 'Not An Id!' })
    )
    expect(store.read()?.challengeId).toBeNull()
  })
})

describe('the session store for the lost passkey', () => {
  const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
  function fakeStorage() {
    const map = new Map<string, string>()
    return {
      map,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    }
  }

  it('keeps a credential id for a day, and only an id', async () => {
    const { sessionLostStore, LOST_MAX_AGE_MS } =
      await import('../../lib/passkey/lostPasskey')
    expect(LOST_MAX_AGE_MS).toBe(24 * 60 * 60_000)
    let at = 1_800_000_000_000
    const storage = fakeStorage()
    const store = sessionLostStore(storage, () => at)
    const kept = {
      credentialId: ID,
      answerExpiresAt: at + 5 * 60_000,
      challengeId: 'k57abcdefabcdefabcdefabcdef0001',
    }
    store.write(kept)
    expect(store.read()).toEqual(kept)
    // Never the answer: none of its parts are kept.
    expect([...storage.map.values()].join()).not.toMatch(
      /response|clientData|attestation|authenticator/
    )
    at += LOST_MAX_AGE_MS - 1
    expect(store.read()).toEqual(kept)
    at += 1
    expect(store.read()).toBeNull()
    expect(storage.map.size).toBe(0)
    // Not a credential id, or no time: never kept.
    store.write({
      credentialId: 'short',
      answerExpiresAt: at,
      challengeId: null,
    })
    store.write({ ...kept, credentialId: 'has spaces in it, not base64url' })
    for (const answerExpiresAt of [0, -1, 1.5, Number.NaN]) {
      store.write({ ...kept, answerExpiresAt })
    }
    expect(storage.map.size).toBe(0)
    store.write(kept)
    store.clear()
    expect(store.read()).toBeNull()
  })

  it('never keeps an end past one challenge life and the margin', async () => {
    const { sessionLostStore, CHALLENGE_LIFE_MS, LATE_ANSWER_MARGIN_MS } =
      await import('../../lib/passkey/lostPasskey')
    expect(CHALLENGE_LIFE_MS).toBe(5 * 60_000)
    const at = 1_800_000_000_000
    const longest = at + CHALLENGE_LIFE_MS + LATE_ANSWER_MARGIN_MS
    const storage = fakeStorage()
    const store = sessionLostStore(storage, () => at)
    store.write({
      credentialId: ID,
      answerExpiresAt: longest + 1,
      challengeId: null,
    })
    expect(storage.map.size).toBe(0)
    store.write({
      credentialId: ID,
      answerExpiresAt: longest,
      challengeId: null,
    })
    expect(store.read()).toEqual({
      credentialId: ID,
      answerExpiresAt: longest,
      challengeId: null,
    })
    // A record a script wrote, years ahead: dropped.
    storage.map.set(
      'quilltip:passkey:lost',
      JSON.stringify({ id: ID, until: at + 3 * 365 * 24 * 60 * 60_000, at })
    )
    expect(store.read()).toBeNull()
    expect(storage.map.size).toBe(0)
  })

  it('keeps an id up to the longest WebAuthn allows', async () => {
    const { isCredentialIdText } = await import('../../lib/passkey/lostPasskey')
    expect(isCredentialIdText('A'.repeat(1366))).toBe(true)
    expect(isCredentialIdText('A'.repeat(1367))).toBe(false)
    expect(isCredentialIdText('A'.repeat(16))).toBe(true)
    expect(isCredentialIdText('A'.repeat(15))).toBe(false)
  })

  it('is forgotten on any sign-in, so the next person in this tab does not inherit it', async () => {
    const storage = fakeStorage()
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:4505' },
      PublicKeyCredential: function PublicKeyCredential() {},
      sessionStorage: storage,
    })
    const { sessionLostStore } = await import('../../lib/passkey/lostPasskey')
    const { signInSession } = await import('../../lib/auth/session')
    sessionLostStore().write({
      credentialId: ID,
      answerExpiresAt: Date.now() + 60_000,
      challengeId: null,
    })
    expect(storage.map.size).toBe(1)
    signInSession.markSignedIn()
    signInSession.settle()
    expect(storage.map.size).toBe(0)
  })

  it('drops what it cannot read, a time from the future, and survives blocked storage', async () => {
    const { sessionLostStore } = await import('../../lib/passkey/lostPasskey')
    const at = 1_800_000_000_000
    const storage = fakeStorage()
    const store = sessionLostStore(storage, () => at)
    for (const raw of [
      'not json',
      JSON.stringify({ id: ID }),
      JSON.stringify({ id: ID, until: at, at: at + 1 }),
      JSON.stringify({ id: 'short', until: at, at }),
      JSON.stringify({ id: ID, at }),
      JSON.stringify({ id: ID, until: 'soon', at }),
    ]) {
      storage.map.set('quilltip:passkey:lost', raw)
      expect(store.read()).toBeNull()
      expect(storage.map.size).toBe(0)
    }
    const blocked = sessionLostStore({
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    })
    expect(() =>
      blocked.write({
        credentialId: ID,
        answerExpiresAt: at,
        challengeId: null,
      })
    ).not.toThrow()
    expect(blocked.read()).toBeNull()
    expect(() => blocked.clear()).not.toThrow()
    expect(sessionLostStore(null).read()).toBeNull()
  })
})

describe('the ceremony margins', () => {
  it('uses a held challenge only with 30 s left', () => {
    expect(USE_MARGIN_MS).toBe(30_000)
  })

  it('sends a lost answer again only with 10 s of its challenge left', () => {
    expect(RESEND_MARGIN_MS).toBe(10_000)
  })
})

describe('reusing the passkey already on the device after PASSKEY_FAILED', () => {
  const coded = (code: string) =>
    Object.assign(new Error(code), { data: { code, message: code } })

  it('keeps the attestation in memory on PASSKEY_FAILED and resends it on the next press without making a second passkey', async () => {
    const c = ceremony('register')
    await c.prepare()
    expect(begin).toHaveBeenCalledTimes(1)

    startRegistration.mockResolvedValueOnce({
      id: 'cred-reused-1',
      rawId: 'cred-reused-1',
    })
    signIn.mockRejectedValueOnce(coded('PASSKEY_FAILED'))
    const first = await c.run()!
    expect(first).toEqual({
      ok: false,
      failure: { kind: 'refused', code: 'PASSKEY_FAILED' },
      credentialId: 'cred-reused-1',
    })
    expect(c.lostPasskey()).toBeNull()
    expect(c.hasFresh()).toBe(true)
    expect(begin).toHaveBeenCalledTimes(1)
    expect(startRegistration).toHaveBeenCalledTimes(1)

    // Calling prepare() again while the retryable attestation is fresh reuses it.
    const preparedAgain = await c.prepare()
    expect(preparedAgain.challengeId).toBe('c1')
    expect(begin).toHaveBeenCalledTimes(1)

    // Second press resends the exact same attestation with zero new device prompt.
    signIn.mockResolvedValueOnce({})
    const second = await c.run()!
    expect(second).toEqual({ ok: true, credentialId: 'cred-reused-1' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(signIn).toHaveBeenCalledTimes(2)
    expect(signIn.mock.calls[1]).toEqual(signIn.mock.calls[0])
  })

  it('handles repeated PASSKEY_FAILED and transitions to lost if a retry loses its network answer', async () => {
    const c = ceremony('register')
    await c.prepare()
    startRegistration.mockResolvedValueOnce({
      id: 'cred-reused-2',
      rawId: 'cred-reused-2',
    })
    signIn
      .mockRejectedValueOnce(coded('PASSKEY_FAILED'))
      .mockRejectedValueOnce(coded('PASSKEY_FAILED'))
      .mockRejectedValueOnce(new Error('network dropped'))

    expect((await c.run()!).ok).toBe(false)
    expect((await c.run()!).ok).toBe(false)
    const third = await c.run()!
    expect(third).toEqual({
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'cred-reused-2',
    })
    expect(c.lostCredential()).toBe('cred-reused-2')
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(signIn).toHaveBeenCalledTimes(3)
  })

  it('clears the kept attestation once its challenge expires and respects signedIn / retired / stopped', async () => {
    let isSignedIn = false
    const c = createCeremony('register', {
      begin,
      signIn,
      signedIn: () => isSignedIn,
      now: () => now,
    })
    await c.prepare()
    startRegistration.mockResolvedValueOnce({
      id: 'cred-reused-3',
      rawId: 'cred-reused-3',
    })
    signIn.mockRejectedValueOnce(coded('PASSKEY_FAILED'))
    await c.run()!

    // Stopped at the tap: sends nothing and does not drop the kept passkey.
    const stopped = await c.run({ stopped: () => true })!
    expect(stopped).toEqual({
      ok: false,
      failure: { kind: 'stopped' },
      credentialId: 'cred-reused-3',
    })
    expect(signIn).toHaveBeenCalledTimes(1)

    // Another tab signed in: refuses ALREADY_SIGNED_IN and sends nothing.
    isSignedIn = true
    const signed = await c.run()!
    expect(signed).toEqual({
      ok: false,
      failure: { kind: 'refused', code: 'ALREADY_SIGNED_IN' },
    })
    expect(signIn).toHaveBeenCalledTimes(1)

    // Expiry case: past RESEND_MARGIN_MS, hasFresh becomes false and prepare fetches a fresh challenge.
    isSignedIn = false
    const c2 = ceremony('register')
    await c2.prepare()
    startRegistration.mockResolvedValueOnce({
      id: 'cred-expiring',
      rawId: 'cred-expiring',
    })
    signIn.mockRejectedValueOnce(coded('PASSKEY_FAILED'))
    await c2.run()!
    expect(c2.hasFresh()).toBe(true)
    now += 5 * 60_000 - RESEND_MARGIN_MS + 1
    expect(c2.hasFresh()).toBe(false)
    await c2.prepare()
    expect(begin).toHaveBeenCalledTimes(3)
  })

  it('treats CHALLENGE_USED on retry after PASSKEY_FAILED as a lost passkey so the reader can sign in instead of making a second passkey', async () => {
    const store = memoryStore()
    const c = createCeremony('register', {
      begin,
      signIn,
      lost: store,
      now: () => now,
    })
    await c.prepare()
    startRegistration.mockResolvedValueOnce({
      id: 'cred-already-made-123456',
      rawId: 'cred-already-made-123456',
    })
    // First send committed the account, then an internal error threw before answering.
    signIn
      .mockRejectedValueOnce(coded('PASSKEY_FAILED'))
      .mockRejectedValueOnce(coded('CHALLENGE_USED'))

    const first = await c.run()!
    expect(first).toEqual({
      ok: false,
      failure: { kind: 'refused', code: 'PASSKEY_FAILED' },
      credentialId: 'cred-already-made-123456',
    })
    expect(c.lostPasskey()).toBeNull()

    // Second press resends the kept attestation; server replies CHALLENGE_USED.
    // The ceremony enters lost-passkey recovery instead of a plain refusal.
    const second = await c.run()!
    expect(second).toEqual({
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'cred-already-made-123456',
    })
    expect(c.lostCredential()).toBe('cred-already-made-123456')
    expect(c.lostPasskey()).toMatchObject({
      credentialId: 'cred-already-made-123456',
      challengeId: 'c1',
    })
    expect(store.read()).toMatchObject({
      credentialId: 'cred-already-made-123456',
      challengeId: 'c1',
    })
    expect(begin).toHaveBeenCalledTimes(1)

    // A third tap never creates a second passkey or resends the spent answer.
    const third = await c.run()!
    expect(third).toEqual({
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'cred-already-made-123456',
    })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(signIn).toHaveBeenCalledTimes(2)
    c.dispose()
  })

  it('clears the kept retry attestation when the page is retired', async () => {
    let isRetired = false
    const c = createCeremony('register', {
      begin,
      signIn,
      retired: () => isRetired,
      now: () => now,
    })
    await c.prepare()
    startRegistration.mockResolvedValueOnce({
      id: 'cred-retired-retry-123456',
      rawId: 'cred-retired-retry-123456',
    })
    signIn.mockRejectedValueOnce(coded('PASSKEY_FAILED'))
    await c.run()!
    expect(c.hasFresh()).toBe(true)

    isRetired = true
    expect(await c.run()!).toEqual({
      ok: false,
      failure: { kind: 'refused', code: 'PAGE_RETIRED' },
    })
    // Once cleared by retirement, the old retry attestation is gone even if queried later.
    isRetired = false
    expect(c.hasFresh()).toBe(false)
    expect(signIn).toHaveBeenCalledTimes(1)
    c.dispose()
  })

  it('allocates a fresh press turn on resend taps (lost answer and PASSKEY_FAILED retry) and marks startedEmpty false when a session is stored', async () => {
    const { takeParamsTurn, recordSignOutTurn } =
      await import('../../lib/auth/pressTurn')
    const bag = new Map<string, string>()
    const fakeStorage = {
      get length() {
        return bag.size
      },
      key: (i: number) => Array.from(bag.keys())[i] ?? null,
      getItem: (k: string) => bag.get(k) ?? null,
      setItem: (k: string, v: string) => {
        bag.set(k, String(v))
      },
      removeItem: (k: string) => {
        bag.delete(k)
      },
    }
    vi.stubGlobal('window', {
      ...(globalThis.window as object),
      localStorage: fakeStorage,
    })

    // 1. PASSKEY_FAILED retry tap allocates a fresh turn higher than an intervening sign-out.
    const turns: Array<ReturnType<typeof takeParamsTurn>> = []
    signIn.mockImplementation(
      async (_provider: string, params?: Record<string, unknown>) => {
        turns.push(takeParamsTurn(params))
        if (turns.length === 1) throw coded('PASSKEY_FAILED')
        return { signingIn: true }
      }
    )
    const c1 = createCeremony('register', { begin, signIn, now: () => now })
    await c1.prepare()
    startRegistration.mockResolvedValueOnce({
      id: 'cred-retry-turn-1',
      rawId: 'cred-retry-turn-1',
    })
    await c1.run()!
    recordSignOutTurn(fakeStorage)
    await c1.run()!
    expect(turns).toHaveLength(2)
    expect(turns[0]?.startedEmpty).toBe(true)
    expect(turns[1]?.startedEmpty).toBe(true)
    expect(turns[1]!.seq).toBeGreaterThan(turns[0]!.seq)
    expect(turns[1]!.seq).toBeGreaterThan(2)
    c1.dispose()

    // 2. Lost-answer resend tap while another account is already stored allocates a
    //    fresh turn with startedEmpty: false so it never pushes out that account.
    bag.clear()
    const lostTurns: Array<ReturnType<typeof takeParamsTurn>> = []
    signIn.mockImplementation(
      async (_provider: string, params?: Record<string, unknown>) => {
        lostTurns.push(takeParamsTurn(params))
        if (lostTurns.length === 1) throw new Error('network dropped')
        return { signingIn: true }
      }
    )
    const c2 = createCeremony('register', { begin, signIn, now: () => now })
    await c2.prepare()
    startRegistration.mockResolvedValueOnce({
      id: 'cred-lost-turn-2',
      rawId: 'cred-lost-turn-2',
    })
    await c2.run()!
    bag.set('__convexAuthJWT_local', 'h.eyJzdWIiOiJ1c2VyQXxzQTEifQ.s')
    await c2.run()!
    expect(lostTurns).toHaveLength(2)
    expect(lostTurns[0]?.startedEmpty).toBe(true)
    expect(lostTurns[1]?.startedEmpty).toBe(false)
    expect(lostTurns[1]!.seq).toBeGreaterThan(lostTurns[0]!.seq)
    c2.dispose()
  })
})
