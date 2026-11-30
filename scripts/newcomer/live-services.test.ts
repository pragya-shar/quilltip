import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'

/**
 * The live services against stand-ins of the passkey flow, the key store,
 * its reservation and the page's Convex client: what each server answer
 * becomes for the sheet, and that a late answer never makes a second
 * account, grant or tip.
 */

const flows: {
  kind: string
  deps: { credentialId?: string }
  run: ReturnType<typeof vi.fn>
  prepare: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  lostCredential: ReturnType<typeof vi.fn>
  lostPasskey: ReturnType<typeof vi.fn>
  forgetLost: ReturnType<typeof vi.fn>
  checkLost: ReturnType<typeof vi.fn>
}[] = []
vi.mock('@/lib/passkey/flow', () => ({
  createPasskeyFlow: vi.fn((kind: string, deps: { credentialId?: string }) => {
    const flow = {
      kind,
      deps,
      run: vi.fn(),
      prepare: vi.fn(async () => ({ challengeId: 'c', expiresAt: 0 })),
      dispose: vi.fn(),
      lostCredential: vi.fn(() => null),
      lostPasskey: vi.fn(() => null),
      forgetLost: vi.fn(() => true),
      checkLost: vi.fn(async () => null),
    }
    flows.push(flow)
    return flow
  }),
}))
vi.mock('@/lib/passkey/lostPasskey', () => ({ forgetLostPasskey: vi.fn() }))
vi.mock('convex/browser', () => ({
  ConvexHttpClient: vi.fn(() => ({ mutation: vi.fn() })),
}))
const reservation = {
  reserveKey: vi.fn(async () => 'reserved'),
  setupCheck: vi.fn(async () => 'free'),
  requestSettled: vi.fn(),
  cancelReservation: vi.fn(),
}
vi.mock('@/lib/addMoney/keyReservation', () => ({
  browserReservationDeps: () => ({}),
  keysNotToReuse: () => new Set<string>(),
  reserveKey: (...a: unknown[]) =>
    (reservation.reserveKey as (...x: unknown[]) => unknown)(...a),
  setupCheck: (...a: unknown[]) =>
    (reservation.setupCheck as (...x: unknown[]) => unknown)(...a),
  requestSettled: (...a: unknown[]) =>
    (reservation.requestSettled as (...x: unknown[]) => unknown)(...a),
  cancelReservation: (...a: unknown[]) =>
    (reservation.cancelReservation as (...x: unknown[]) => unknown)(...a),
}))
vi.mock('@/lib/addMoney/deviceKey', () => ({
  deviceKeyStore: () => ({ list: async () => [], forget: async () => {} }),
  deviceKeyFor: vi.fn(async () => ({
    publicKey: 'ab'.repeat(32),
    extractable: false,
  })),
}))
vi.mock('@/lib/stellar/v2/tab/config', () => ({
  tabConfig: () => ({ tabContractId: 'CTAB', networkPassphrase: 'Test' }),
}))
vi.mock('@/lib/stellar/v2/config', () => ({
  v2Config: () => ({ network: 'TESTNET' }),
}))
vi.mock('@/components/newcomer/keySupport', () => ({
  keySupport: async () => 'yes',
}))

const KEY = 'ab'.repeat(32)
const refusal = (code: string) =>
  Object.assign(new Error(code), { data: { code, message: code } })

type Stage = 'setting-up' | 'ready' | 'failed'
function convexWith(answers: { grantFirst: () => Promise<unknown> }) {
  let stage: Stage = 'setting-up'
  const watchers = new Set<() => void>()
  const myPasskey = () => ({
    account: { stage, keyScope: { contractId: 'CREADER', network: 'TESTNET' } },
  })
  const convex = {
    url: 'https://example.invalid',
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never)
      if (name.includes('offer')) return { mode: 'grant', giftCents: 500 }
      if (name.includes('publicTipTerms')) return { perTipCents: 500 }
      return myPasskey()
    }),
    action: vi.fn(async () => answers.grantFirst()),
    mutation: vi.fn(async () => ({})),
    watchQuery: vi.fn(() => ({
      onUpdate(cb: () => void) {
        watchers.add(cb)
        return () => watchers.delete(cb)
      },
      localQueryResult: () => myPasskey(),
    })),
  }
  return {
    convex,
    setStage(next: Stage) {
      stage = next
      watchers.forEach((w) => w())
    },
  }
}

async function load() {
  vi.resetModules()
  flows.length = 0
  return import('@/components/newcomer/live/services')
}

beforeEach(() => {
  reservation.reserveKey.mockClear()
  reservation.requestSettled.mockClear()
  reservation.cancelReservation.mockClear()
})
afterEach(() => vi.useRealTimers())

describe('the grant, when its answer is late', () => {
  it('the deploy succeeds but its reply is lost: waiting, then the same grant, one key', async () => {
    const m = await load()
    let n = 0
    const c = convexWith({
      grantFirst: async () => {
        n += 1
        if (n === 1) throw refusal('PRACTICE_ACCOUNT_WAITING')
        return { txHash: 't' }
      },
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const first = live.grantGift({ devicePublicKey: KEY })
    // The account's stage reaches the page later than the deploy.
    await new Promise((r) => setTimeout(r, 0))
    c.setStage('ready')
    expect(await first).toEqual({ ok: 'pending' })
    expect(await live.grantGift({ devicePublicKey: KEY })).toEqual({ ok: true })
    expect({
      keys: c.convex.action.mock.calls.map(
        (call) =>
          ((call as unknown[])[1] as { devicePublicKey: string })
            .devicePublicKey
      ),
      settled: reservation.requestSettled.mock.calls.length,
      cancelled: reservation.cancelReservation.mock.calls.length,
    }).toEqual({ keys: [KEY, KEY], settled: 1, cancelled: 0 })
  })

  it('the grant lands after the sheet gave up waiting: no answer is not a refusal', async () => {
    const m = await load()
    let n = 0
    const c = convexWith({
      grantFirst: async () => {
        n += 1
        if (n === 1) throw new Error('fetch failed')
        return { txHash: 't' }
      },
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    // Thrown as no answer: the flow counts it as pending and asks again.
    await expect(live.grantGift({ devicePublicKey: KEY })).rejects.toThrow(
      'fetch failed'
    )
    expect(reservation.cancelReservation).not.toHaveBeenCalled()
    expect(await live.grantGift({ devicePublicKey: KEY })).toEqual({ ok: true })
  })

  it('maps each confirmed refusal, and gives the reservation back', async () => {
    const m = await load()
    const seen: Record<string, unknown> = {}
    for (const code of [
      'PRACTICE_EMPTY',
      'PRACTICE_ACCOUNT_FAILED',
      'PRACTICE_NOT_PASSKEY',
      'SIGN_IN_AGAIN',
      'PRACTICE_BUSY',
      'PRACTICE_PAUSED',
    ]) {
      const c = convexWith({
        grantFirst: async () => {
          throw refusal(code)
        },
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      seen[code] = await m.liveServices().grantGift({ devicePublicKey: KEY })
    }
    expect(seen).toEqual({
      PRACTICE_EMPTY: { ok: false, reason: 'empty' },
      PRACTICE_ACCOUNT_FAILED: { ok: false, reason: 'account-failed' },
      PRACTICE_NOT_PASSKEY: { ok: false, reason: 'not-passkey' },
      SIGN_IN_AGAIN: { ok: false, reason: 'sign-in-again' },
      PRACTICE_BUSY: { ok: false, reason: 'run-out' },
      PRACTICE_PAUSED: { ok: false, reason: 'paused' },
    })
    expect(reservation.cancelReservation).toHaveBeenCalledTimes(6)
  })

  it('another tab holds the key: waits for that same grant, sends nothing', async () => {
    const m = await load()
    reservation.reserveKey.mockResolvedValueOnce('sent-elsewhere' as never)
    const c = convexWith({ grantFirst: async () => ({ txHash: 't' }) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    expect(await m.liveServices().grantGift({ devicePublicKey: KEY })).toEqual({
      ok: 'pending',
    })
    expect(c.convex.action).not.toHaveBeenCalled()
  })
})

describe('the passkey, when its answer is late', () => {
  it('an unknown outcome: no second passkey; the one resend, then the bound sign-in is ready', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    const unknown = {
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'cred-1',
    }
    register.run.mockResolvedValueOnce(unknown).mockResolvedValueOnce(unknown)
    const made = await live.createPasskey(prepared.create)
    await expect(live.openAccount(made)).rejects.toMatchObject({
      kind: 'network',
    })
    await expect(live.openAccount(made)).rejects.toMatchObject({
      kind: 'network',
    })
    const signIns = flows.filter((f) => f.kind === 'signIn')
    expect({
      creates: register.run.mock.calls.length,
      bound: signIns.map((f) => f.deps.credentialId),
      boundPrepared: signIns[0]?.prepare.mock.calls.length,
    }).toEqual({ creates: 2, bound: ['cred-1'], boundPrepared: 1 })
  })

  it('the bound sign-in: not yet, no account, and a passkey on another device', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.run.mockResolvedValue({
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'cred-2',
    })
    const made = await live.createPasskey(prepared.create)
    await live.openAccount(made).catch(() => {})
    const bound = flows.find((f) => f.kind === 'signIn')!
    const noAccount = {
      ok: false,
      failure: { kind: 'refused', code: 'PASSKEY_NO_ACCOUNT' },
      credentialId: 'cred-2',
    }
    bound.run
      .mockResolvedValueOnce({ ...noAccount, notYet: true, retryAt: 123 })
      .mockResolvedValueOnce({ ...noAccount, noAccount: true })
      .mockResolvedValueOnce({ ok: false, failure: { kind: 'cancelled' } })
    register.checkLost.mockResolvedValueOnce({
      credentialId: 'cred-2',
      outcome: 'account',
    })
    const kinds: unknown[] = []
    for (let i = 0; i < 3; i++)
      kinds.push(
        await live.signInWithPasskey!(made).catch(
          (e: { kind: string; detail: unknown }) => [e.kind, e.detail]
        )
      )
    expect(kinds).toEqual([
      ['not-yet', { retryAt: 123 }],
      ['not-recognized', {}],
      ['account-elsewhere', {}],
    ])
    // The lost passkey is forgotten only on the no-account answer.
    expect(register.forgetLost).toHaveBeenCalledTimes(1)
    expect(flows.filter((f) => f.kind === 'signIn')).toHaveLength(1)
  })

  it('a limit before the prompt is "busy", with its cause', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    const tries: unknown[] = []
    for (const code of [
      'PASSKEY_BUSY_NETWORK',
      'PASSKEY_BUSY_REQUESTS',
      'PASSKEY_BUSY',
    ]) {
      register.prepare.mockRejectedValueOnce(refusal(code))
      tries.push(
        await live.prepare().then(
          () => 'prepared',
          (e: { kind: string; detail: unknown }) => [e.kind, e.detail]
        )
      )
    }
    expect(tries).toEqual([
      ['busy', { busy: 'network' }],
      ['busy', { busy: 'requests' }],
      ['busy', { busy: 'shared' }],
    ])
  })
})

describe('what the first tip loads', () => {
  /** Every local module reachable from `file` by static or dynamic import. */
  const reach = (file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file)) return seen
    seen.add(file)
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(
      /(?:from|import\()\s*'(@\/[^']+|\.{1,2}\/[^']+)'/g
    )) {
      const spec = m[1]!
      const base = spec.startsWith('@/')
        ? path.resolve(spec.slice(2))
        : path.resolve(path.dirname(file), spec)
      for (const ext of ['.ts', '.tsx', '/index.ts', '/index.tsx'])
        if (existsSync(base + ext)) {
          reach(base + ext, seen)
          break
        }
    }
    return seen
  }

  it('the passkey signer for balance calls is never on the first tip path', () => {
    const files = [
      'components/newcomer/live/services.ts',
      'components/newcomer/flow.ts',
      'components/newcomer/sheets/FirstTip.tsx',
      'components/read/FirstTipHandoff.tsx',
      'shell/firstTipBar.ts',
    ].flatMap((f) => [...reach(path.resolve(f))])
    expect(files.filter((f) => /lib\/balance\/passkeySigner/.test(f))).toEqual(
      []
    )
  })
})
