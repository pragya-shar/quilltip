/**
 * A press that asks for a passkey is drawn as pressed for at least
 * PROMPT_SEEN_MS (lib/passkey/promptWait.ts), also when the browser refuses
 * at once or passkeys are not supported. A passkey that is made or accepted
 * is never held back, an explicit cancel ends at once, and the browser call
 * stays the first thing the press does.
 *
 * Covers both WebAuthn entry points in the app:
 * - lib/passkey/ceremony.ts (signIn, register, add)
 * - lib/passkey/approve.ts (article tips and balance approvals)
 */
import { Address, Networks, StrKey, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { contractFn } from '../../convex/lib/sponsor/policy'
import {
  approvePasskeyRequest,
  PasskeyApprovalRefused,
} from '../../lib/passkey/approve'
import { INSTANT_REFUSAL_MS } from '../../lib/passkey/promptSeen'
import { PROMPT_SEEN_MS } from '../../lib/passkey/promptWait'

const startRegistration = vi.fn()
const startAuthentication = vi.fn()
const cancelCeremony = vi.fn()
let librarySupports = () => true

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

const { createCeremony } = await import('../../lib/passkey/ceremony')

const now = 1_000_000
let issued = 0
const begin = vi.fn(async () => ({
  challengeId: `c${++issued}`,
  expiresAt: now + 5 * 60_000,
  options: { challenge: `ch${issued}` } as never,
}))
const signIn = vi.fn(async () => ({}))
const finish = vi.fn(async () => ({}))

function makeCeremony(kind: 'signIn' | 'register' | 'add') {
  return kind === 'add'
    ? createCeremony('add', { begin, finish, now: () => now })
    : createCeremony(kind, { begin, signIn, now: () => now })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  issued = 0
  librarySupports = () => true
  begin.mockClear()
  signIn.mockReset()
  signIn.mockResolvedValue({})
  finish.mockReset()
  finish.mockResolvedValue({})
  startRegistration.mockReset()
  startRegistration.mockResolvedValue({ id: 'cred-1', rawId: 'cred-1' })
  startAuthentication.mockReset()
  startAuthentication.mockResolvedValue({ id: 'cred-1', rawId: 'cred-1' })
  cancelCeremony.mockClear()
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ceremony prompt-seen wait', () => {
  for (const kind of ['signIn', 'register', 'add'] as const) {
    it.each([
      [
        'NotAllowedError',
        () =>
          kind === 'add'
            ? new WebAuthnError({
                message: 'refused',
                code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
                cause: Object.assign(new Error('refused'), {
                  name: 'NotAllowedError',
                }),
              })
            : Object.assign(new Error('refused'), { name: 'NotAllowedError' }),
        'cancelled',
      ],
      [
        'NotSupportedError',
        () =>
          kind === 'add'
            ? new WebAuthnError({
                message: 'unsupported',
                code: 'ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG',
                cause: Object.assign(new Error('unsupported'), {
                  name: 'NotSupportedError',
                }),
              })
            : Object.assign(new Error('unsupported'), {
                name: 'NotSupportedError',
              }),
        'unsupported',
      ],
    ])(
      `${kind}: instant %s holds for PROMPT_SEEN_MS, fetches next challenge at once, and blocks double-tap`,
      async (_name, makeError, expectedKind) => {
        const c = makeCeremony(kind)
        await c.prepare()
        const startMock =
          kind === 'signIn' ? startAuthentication : startRegistration
        startMock.mockRejectedValueOnce(makeError())

        const settled = vi.fn()
        const run = c.run()
        expect(run).not.toBeNull()
        void run!.then(settled)

        await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
        expect(settled).not.toHaveBeenCalled()
        expect(c.isRunning()).toBe(true)
        // A second press during the pressed window does not start another run.
        expect(c.run()).toBeNull()
        // Next challenge was already requested in parallel with the wait.
        expect(begin).toHaveBeenCalledTimes(2)

        await vi.advanceTimersByTimeAsync(1)
        expect(settled).toHaveBeenCalledExactlyOnceWith(
          kind === 'signIn' && expectedKind === 'cancelled'
            ? { ok: false, failure: { kind: expectedKind }, instant: true }
            : { ok: false, failure: { kind: expectedKind } }
        )
        expect(c.isRunning()).toBe(false)
        c.dispose()
      }
    )

    it(`${kind}: unsupported browser check holds for PROMPT_SEEN_MS`, async () => {
      const c = makeCeremony(kind)
      await c.prepare()
      librarySupports = () => false

      const settled = vi.fn()
      const run = c.run()
      expect(run).not.toBeNull()
      void run!.then(settled)

      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
      expect(settled).not.toHaveBeenCalled()
      expect(c.isRunning()).toBe(true)
      expect(c.run()).toBeNull()

      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toHaveBeenCalledExactlyOnceWith({
        ok: false,
        failure: { kind: 'unsupported' },
      })
      expect(c.isRunning()).toBe(false)
      c.dispose()
    })

    it(`${kind}: prompt closed after PROMPT_SEEN_MS settles at once with no extra delay`, async () => {
      const c = makeCeremony(kind)
      await c.prepare()
      let fail!: (error: Error) => void
      const startMock =
        kind === 'signIn' ? startAuthentication : startRegistration
      startMock.mockImplementationOnce(
        () => new Promise((_, reject) => (fail = reject))
      )

      const settled = vi.fn()
      void c.run()!.then(settled)
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
      expect(settled).not.toHaveBeenCalled()

      fail(Object.assign(new Error('closed'), { name: 'NotAllowedError' }))
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toHaveBeenCalledOnce()
      expect(settled.mock.calls[0]![0]).not.toHaveProperty('instant')
      if (kind !== 'add') {
        expect(settled).toHaveBeenCalledExactlyOnceWith({
          ok: false,
          failure: { kind: 'cancelled' },
        })
      }
      c.dispose()
    })

    it(`${kind}: explicit cancel() settles at once without waiting PROMPT_SEEN_MS`, async () => {
      const c = makeCeremony(kind)
      await c.prepare()
      const startMock =
        kind === 'signIn' ? startAuthentication : startRegistration
      startMock.mockImplementationOnce(() => new Promise(() => {}))

      const settled = vi.fn()
      void c.run()!.then(settled)
      expect(c.cancel()).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toHaveBeenCalledOnce()
      expect(settled.mock.calls[0]![0]).not.toHaveProperty('instant')
      if (kind !== 'add') {
        expect(settled).toHaveBeenCalledExactlyOnceWith({
          ok: false,
          failure: { kind: 'cancelled' },
        })
      }
      expect(c.isRunning()).toBe(false)
      c.dispose()
    })

    it(`${kind}: accepted passkey settles at once and leaves no prompt-seen timer`, async () => {
      const c = makeCeremony(kind)
      await c.prepare()
      const settled = vi.fn()
      void c.run()!.then(settled)
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toHaveBeenCalledExactlyOnceWith({
        ok: true,
        credentialId: 'cred-1',
      })
      c.dispose()
      expect(vi.getTimerCount()).toBe(0)
    })

    it(`${kind}: starts WebAuthn synchronously before scheduling the wait timer`, async () => {
      const order: string[] = []
      const c = makeCeremony(kind)
      await c.prepare()
      const startMock =
        kind === 'signIn' ? startAuthentication : startRegistration
      startMock.mockImplementationOnce(() => {
        order.push('webauthn')
        return Promise.reject(
          Object.assign(new Error('refused'), { name: 'NotAllowedError' })
        )
      })
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      setTimeoutSpy.mockImplementation(((fn: TimerHandler, ms?: number) => {
        if (ms === PROMPT_SEEN_MS) order.push('timer')
        return 0 as never
      }) as unknown as typeof setTimeout)
      try {
        void c.run()
        expect(order).toEqual(['webauthn', 'timer'])
      } finally {
        setTimeoutSpy.mockRestore()
        c.dispose()
      }
    })
  }

  it('signIn: a dismissal at or after INSTANT_REFUSAL_MS (by timer, wall clock, or backward clock) never marks instant', async () => {
    // 1. Timer alone elapsed >= INSTANT_REFUSAL_MS (real prompt closed).
    let clock = now
    const makeClocked = () =>
      createCeremony('signIn', { begin, signIn, now: () => clock })
    const byTimer = makeClocked()
    await byTimer.prepare()
    let fail1!: (error: Error) => void
    startAuthentication.mockImplementationOnce(
      () => new Promise((_, reject) => (fail1 = reject))
    )
    const p1 = byTimer.run()!
    await vi.advanceTimersByTimeAsync(INSTANT_REFUSAL_MS)
    fail1(Object.assign(new Error('closed'), { name: 'NotAllowedError' }))
    await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
    expect(await p1).toEqual({ ok: false, failure: { kind: 'cancelled' } })
    byTimer.dispose()

    // 2. Wall clock elapsed >= INSTANT_REFUSAL_MS even if JS timer paused
    // while a native OS sheet was open (e.g. iOS Safari suspending timers).
    const byClock = makeClocked()
    await byClock.prepare()
    let fail2!: (error: Error) => void
    startAuthentication.mockImplementationOnce(
      () => new Promise((_, reject) => (fail2 = reject))
    )
    const p2 = byClock.run()!
    clock += INSTANT_REFUSAL_MS
    fail2(Object.assign(new Error('closed'), { name: 'NotAllowedError' }))
    await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
    expect(await p2).toEqual({ ok: false, failure: { kind: 'cancelled' } })
    byClock.dispose()

    // 3. Wall clock jumped backwards: never misclassified as instant.
    const backwards = makeClocked()
    await backwards.prepare()
    let fail3!: (error: Error) => void
    startAuthentication.mockImplementationOnce(
      () => new Promise((_, reject) => (fail3 = reject))
    )
    const p3 = backwards.run()!
    clock -= 500
    fail3(Object.assign(new Error('closed'), { name: 'NotAllowedError' }))
    await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
    expect(await p3).toEqual({ ok: false, failure: { kind: 'cancelled' } })
    backwards.dispose()
  })

  it('dispose() clears an active prompt-seen timer', async () => {
    const c = makeCeremony('signIn')
    await c.prepare()
    startAuthentication.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { name: 'NotAllowedError' })
    )
    const settled = vi.fn()
    void c.run()!.then(settled)
    await vi.advanceTimersByTimeAsync(10)
    expect(settled).not.toHaveBeenCalled()
    c.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toHaveBeenCalledOnce()
  })
})

describe('approvePasskeyRequest prompt-seen wait', () => {
  const c = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
  const CORE = c(31)
  const WRITER = c(7)
  const VERIFIER = c(30)
  const SEQ = 5_000_000
  const CRED = Buffer.alloc(16, 5)
  const REF = 'aa'.repeat(32)
  const HASH = 'bb'.repeat(32)
  const chain = {
    networkPassphrase: Networks.TESTNET,
    tabContractId: c(21),
    tokenContractId: c(22),
    coreContractId: CORE,
    verifierContractId: VERIFIER,
  }
  const expected = {
    call: 'register_article' as const,
    articleRef: REF,
    contentHash: HASH,
    arweaveId: null,
  }

  function makeEntry() {
    const bytes = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'))
    const root = new xdr.SorobanAuthorizedInvocation({
      function: contractFn(CORE, 'register_article', [
        new Address(WRITER).toScVal(),
        bytes(REF),
        bytes(HASH),
        xdr.ScVal.scvVoid(),
        xdr.ScVal.scvVec([]),
      ]),
      subInvocations: [],
    } as never)
    const C = xdr.SorobanCredentials as unknown as Record<
      string,
      (v: unknown) => xdr.SorobanCredentials
    >
    return new xdr.SorobanAuthorizationEntry({
      credentials: C.sorobanCredentialsAddressV2!(
        new xdr.SorobanAddressCredentials({
          address: new Address(WRITER).toScAddress(),
          nonce: BigInt(91),
          signatureExpirationLedger: 0,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation: root,
    }).toXDR('base64')
  }

  function der(raw: Uint8Array): Uint8Array {
    const int = (slice: Uint8Array) => {
      let i = 0
      while (i < slice.length - 1 && slice[i] === 0) i++
      const trimmed = slice.subarray(i)
      const needsZero = (trimmed[0]! & 0x80) !== 0
      return Buffer.concat([
        Buffer.from([0x02, trimmed.length + (needsZero ? 1 : 0)]),
        ...(needsZero ? [Buffer.from([0])] : []),
        Buffer.from(trimmed),
      ])
    }
    const body = Buffer.concat([
      int(raw.subarray(0, 32)),
      int(raw.subarray(32)),
    ])
    return new Uint8Array(
      Buffer.concat([Buffer.from([0x30, body.length]), body])
    )
  }

  async function setup() {
    const keys = (await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    )) as CryptoKeyPair
    const publicKey = Buffer.from(
      await crypto.subtle.exportKey('raw', keys.publicKey)
    ).toString('hex')
    const get = vi.fn(async (options: CredentialRequestOptions) => {
      const challenge = Buffer.from(
        options.publicKey!.challenge as Uint8Array
      ).toString('base64url')
      const authData = Buffer.concat([
        Buffer.alloc(32, 1),
        Buffer.from([5]),
        Buffer.alloc(4),
      ])
      const clientData = Buffer.from(
        JSON.stringify({
          type: 'webauthn.get',
          challenge,
          origin: 'http://localhost',
        })
      )
      const digest = new Uint8Array(
        await crypto.subtle.digest('SHA-256', clientData)
      )
      const raw = new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          keys.privateKey,
          Buffer.concat([authData, digest])
        )
      )
      const ab = (b: Uint8Array) =>
        b.buffer.slice(b.byteOffset, b.byteOffset + b.length)
      return {
        type: 'public-key',
        id: CRED.toString('base64url'),
        rawId: ab(CRED),
        response: {
          authenticatorData: ab(authData),
          clientDataJSON: ab(clientData),
          signature: ab(der(raw)),
        },
      } as unknown as Credential
    })
    const req = {
      requestId: 'req-1',
      clock: { sequence: SEQ, closedAt: Math.floor(now / 1000) },
      maxTime: Math.floor(now / 1000) + 120,
      payload: {
        kind: 'auth' as const,
        entries: [{ b64: makeEntry(), contexts: 1, expiration: SEQ + 100 }],
      },
    }
    const opts = (
      over: Partial<Parameters<typeof approvePasskeyRequest>[0]> = {}
    ) => ({
      account: WRITER,
      credentialId: CRED.toString('base64url'),
      publicKey,
      chain,
      expected,
      ledger: () => ({ sequence: SEQ, readAt: now }),
      credentials: { get },
      now: () => now,
      ...over,
    })
    return { get, req, opts }
  }

  it.each([
    ['NotAllowedError', 'PASSKEY_CANCELLED'],
    ['NotSupportedError', 'PASSKEY_FAILED'],
  ])(
    'instant %s holds for PROMPT_SEEN_MS before rejecting with %s',
    async (name, code) => {
      const { get, req, opts } = await setup()
      get.mockRejectedValueOnce(Object.assign(new Error(name), { name }))
      const rejected = vi.fn()
      approvePasskeyRequest(opts(), req).catch(rejected)

      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
      expect(rejected).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      expect(rejected).toHaveBeenCalledOnce()
      expect(rejected.mock.calls[0]![0]).toBeInstanceOf(PasskeyApprovalRefused)
      expect((rejected.mock.calls[0]![0] as PasskeyApprovalRefused).code).toBe(
        code
      )
    }
  )

  it('missing credentials.get holds for PROMPT_SEEN_MS before rejecting with PASSKEY_FAILED', async () => {
    const { req, opts } = await setup()
    const rejected = vi.fn()
    approvePasskeyRequest(
      opts({ credentials: {} as unknown as Pick<CredentialsContainer, 'get'> }),
      req
    ).catch(rejected)

    await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
    expect(rejected).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(rejected).toHaveBeenCalledOnce()
    expect(rejected.mock.calls[0]![0]).toBeInstanceOf(PasskeyApprovalRefused)
    expect((rejected.mock.calls[0]![0] as PasskeyApprovalRefused).code).toBe(
      'PASSKEY_FAILED'
    )
  })

  it('prompt closed after PROMPT_SEEN_MS rejects at once', async () => {
    const { get, req, opts } = await setup()
    let fail!: (error: Error) => void
    get.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject))
    )
    const rejected = vi.fn()
    approvePasskeyRequest(opts(), req).catch(rejected)

    await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
    expect(rejected).not.toHaveBeenCalled()

    fail(Object.assign(new Error('closed'), { name: 'NotAllowedError' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(rejected).toHaveBeenCalledOnce()
  })

  it('explicit abort signal settles at once without waiting PROMPT_SEEN_MS', async () => {
    const { get, req, opts } = await setup()
    const controller = new AbortController()
    get.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          controller.signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          )
        })
    )
    const rejected = vi.fn()
    approvePasskeyRequest(opts({ signal: controller.signal }), req).catch(
      rejected
    )
    controller.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(rejected).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('accepted signature resolves at once and leaves no timer', async () => {
    const { req, opts } = await setup()
    // Resolves without advancing fake timers at all (never held back).
    const signed = await approvePasskeyRequest(opts(), req)
    expect(signed.requestId).toBe(req.requestId)
    expect(signed.kind).toBe('auth')
    if (signed.kind === 'auth') expect(signed.signedEntries).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('pre-prompt refusals (REQUEST_STALE, LEDGER_UNKNOWN) reject immediately without waiting', async () => {
    const { req, opts } = await setup()
    const stale = vi.fn()
    approvePasskeyRequest(opts(), {
      ...req,
      maxTime: Math.floor(now / 1000) + 1,
    }).catch(stale)
    const noLedger = vi.fn()
    approvePasskeyRequest(opts({ ledger: () => null }), req).catch(noLedger)
    await vi.advanceTimersByTimeAsync(0)
    expect(stale).toHaveBeenCalledOnce()
    expect((stale.mock.calls[0]![0] as PasskeyApprovalRefused).code).toBe(
      'REQUEST_STALE'
    )
    expect(noLedger).toHaveBeenCalledOnce()
    expect((noLedger.mock.calls[0]![0] as PasskeyApprovalRefused).code).toBe(
      'LEDGER_UNKNOWN'
    )
    expect(vi.getTimerCount()).toBe(0)
  })

  it('calls credentials.get synchronously before scheduling the wait timer', async () => {
    const { get, req, opts } = await setup()
    const order: string[] = []
    get.mockImplementationOnce(() => {
      order.push('credentials.get')
      return Promise.reject(
        Object.assign(new Error('refused'), { name: 'NotAllowedError' })
      )
    })
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    setTimeoutSpy.mockImplementation(((fn: TimerHandler, ms?: number) => {
      if (ms === PROMPT_SEEN_MS) order.push('timer')
      return 0 as never
    }) as unknown as typeof setTimeout)
    try {
      approvePasskeyRequest(opts(), req).catch(() => {})
      expect(order).toEqual(['credentials.get', 'timer'])
    } finally {
      setTimeoutSpy.mockRestore()
    }
  })
})
