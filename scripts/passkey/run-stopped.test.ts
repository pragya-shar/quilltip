/**
 * A creating run its caller lets go (`RunOptions.stopped`, the newcomer
 * flow's sign-out): read once the device has answered, before the answer
 * is sent. Stopped by then, nothing is sent, so the server makes no account
 * and no session is stored, and nothing is kept as lost: the next press
 * makes a new passkey. Stopped once the send has started, the run goes on
 * as it always did. Without the check, and for a sign-in, every run is as
 * it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const startRegistration = vi.fn()
const startAuthentication = vi.fn()
vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: (o: unknown) => startRegistration(o),
  startAuthentication: (o: unknown) => startAuthentication(o),
  WebAuthnAbortService: { cancelCeremony: () => {} },
  WebAuthnError: class WebAuthnError extends Error {},
  browserSupportsWebAuthn: () => true,
}))

const { createPasskeyFlow } = await import('../../lib/passkey/flow')
const { signInSession } = await import('../../lib/auth/session')
import type { KeptPasskey } from '../../lib/passkey/lostPasskey'

const ID = 'credAAAAAAAAAAAAAAAAAAAA'
const now = Date.now()
let issued = 0
const beginRegistration = vi.fn(async () => ({
  challengeId: `c${++issued}`,
  expiresAt: now + 5 * 60_000,
  options: { challenge: `ch${issued}` } as never,
}))
const beginSignIn = vi.fn(async () => ({
  challengeId: `s${++issued}`,
  expiresAt: now + 5 * 60_000,
  options: { challenge: `sh${issued}` } as never,
}))
const signIn = vi.fn(
  async (_provider: 'passkey', _params: Record<string, string>) => ({})
)
let kept: KeptPasskey | null = null
const lost = {
  read: () => kept,
  write: (k: KeptPasskey) => void (kept = k),
  clear: () => void (kept = null),
}
const markSignedIn = vi.spyOn(signInSession, 'markSignedIn')

/** A promise and the hand that settles it. */
function later<T>() {
  let settle!: (value: T) => void
  const promise = new Promise<T>((resolve) => (settle = resolve))
  return { promise, settle }
}
const ticks = async (n = 6) => {
  for (let i = 0; i < n; i++) await Promise.resolve()
}

/** Every flow a test made, disposed after it (no renewal outlives it). */
const made: { dispose(): void }[] = []
const keep = <F extends { dispose(): void }>(flow: F): F => (
  made.push(flow),
  flow
)
const creating = () =>
  keep(
    createPasskeyFlow('register', {
      convex: { mutation: beginSignIn as never },
      signIn,
      beginRegistration,
      signedIn: () => false,
      lost,
      now: () => now,
    })
  )

beforeEach(() => {
  issued = 0
  kept = null
  beginRegistration.mockClear()
  beginSignIn.mockClear()
  signIn.mockReset()
  signIn.mockImplementation(async () => ({}))
  markSignedIn.mockReset()
  markSignedIn.mockImplementation(() => {})
  startRegistration.mockReset()
  startAuthentication.mockReset()
  startRegistration.mockResolvedValue({ id: ID, rawId: ID })
  startAuthentication.mockResolvedValue({ id: ID, rawId: ID })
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
  for (const flow of made.splice(0)) flow.dispose()
  vi.unstubAllGlobals()
})

describe('a creating run let go by its caller', () => {
  it('stopped while the system prompt is up: the answer is never sent, nothing is stored or kept, and the next press makes a new passkey', async () => {
    const device = later<unknown>()
    startRegistration.mockReturnValueOnce(device.promise)
    const flow = creating()
    await flow.prepare()
    let stop = false
    const run = flow.run({ stopped: () => stop })!
    await ticks()
    expect(flow.atDevice()).toBe(true)
    stop = true
    device.settle({ id: ID, rawId: ID })
    expect(await run).toEqual({
      ok: false,
      failure: { kind: 'stopped' },
      credentialId: ID,
    })
    expect({
      sent: signIn.mock.calls.length,
      signedIn: markSignedIn.mock.calls.length,
      lost: flow.lostCredential(),
      kept,
    }).toEqual({ sent: 0, signedIn: 0, lost: null, kept: null })
    // The next press: a new challenge, a new passkey, and its own send.
    await flow.prepare()
    expect(await flow.run()).toMatchObject({ ok: true })
    expect(startRegistration).toHaveBeenCalledTimes(2)
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(signIn.mock.calls[0]![1]).toMatchObject({ challengeId: 'c2' })
  })

  it('after a stop the next challenge is fetched by itself, so the next press opens its prompt inside the tap', async () => {
    const device = later<unknown>()
    startRegistration.mockReturnValueOnce(device.promise)
    const flow = creating()
    await flow.prepare()
    let stop = false
    const run = flow.run({ stopped: () => stop })!
    await ticks()
    stop = true
    device.settle({ id: ID, rawId: ID })
    await run
    // No prepare() from the caller: the run itself asked for the next one.
    await vi.waitFor(() => expect(beginRegistration).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(flow.hasFresh()).toBe(true))
    const next = flow.run()
    expect(next).not.toBeNull()
    expect(await next).toMatchObject({ ok: true })
    expect(signIn.mock.calls[0]![1]).toMatchObject({ challengeId: 'c2' })
  })

  it('stopped as the device answers, before the send: nothing is sent', async () => {
    const device = later<unknown>()
    startRegistration.mockReturnValueOnce(device.promise)
    const flow = creating()
    await flow.prepare()
    let stop = false
    let read = 0
    const run = flow.run({
      stopped: () => {
        read += 1
        return stop
      },
    })!
    await ticks()
    // The device answers, and the stop lands before the answer goes out.
    device.settle({ id: ID, rawId: ID })
    stop = true
    expect(await run).toMatchObject({ ok: false, failure: { kind: 'stopped' } })
    expect({
      read,
      sent: signIn.mock.calls.length,
      signedIn: markSignedIn.mock.calls.length,
    }).toEqual({ read: 1, sent: 0, signedIn: 0 })
  })

  it('stopped once the send has started: the sign-in goes on, as it always did (the stated limit)', async () => {
    const answer = later<unknown>()
    signIn.mockReturnValueOnce(answer.promise as Promise<object>)
    const flow = creating()
    await flow.prepare()
    let stop = false
    const run = flow.run({ stopped: () => stop })!
    await vi.waitFor(() => expect(signIn).toHaveBeenCalledTimes(1))
    stop = true
    answer.settle({})
    expect(await run).toMatchObject({ ok: true })
    expect(markSignedIn).toHaveBeenCalledTimes(1)
  })

  it('never stopped: the answer is sent and the page signs in, as without the check', async () => {
    const flow = creating()
    await flow.prepare()
    expect(await flow.run({ stopped: () => false })).toMatchObject({
      ok: true,
    })
    expect([signIn.mock.calls.length, markSignedIn.mock.calls.length]).toEqual([
      1, 1,
    ])
  })
})

describe('every other caller is unchanged', () => {
  it('a creating run with no check: sent and signed in', async () => {
    const flow = creating()
    await flow.prepare()
    expect(await flow.run()).toMatchObject({ ok: true })
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(signIn.mock.calls[0]![1]).toMatchObject({ flow: 'register' })
    expect(markSignedIn).toHaveBeenCalledTimes(1)
  })

  it('a sign-in ignores the check: its answer is sent whatever it says', async () => {
    const flow = keep(
      createPasskeyFlow('signIn', {
        convex: { mutation: beginSignIn as never },
        signIn,
        now: () => now,
      })
    )
    await flow.prepare()
    expect(await flow.run({ stopped: () => true })).toMatchObject({
      ok: true,
    })
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(signIn.mock.calls[0]![1]).toMatchObject({ flow: 'signIn' })
    expect(markSignedIn).toHaveBeenCalledTimes(1)
  })
})
