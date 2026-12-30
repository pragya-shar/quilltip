import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { FIRST_TIP_FOR_MS } from '@/lib/payments/firstTipRequest'
import {
  OPENING_LIMIT_MS,
  READY_WAIT_MS,
  firstTip,
  firstTipUnderWay,
  firstTipWriter,
} from '@/shell/firstTip'
import { sheetStack } from '@/shell/sheetStack'
import {
  createFlow,
  DISPOSE_AFTER_MS,
  FLOW_LIMIT_MS,
  PREPARED_MAX_MS,
  type TipIntent,
} from '@/components/newcomer/flow'
import {
  NewcomerError,
  installNewcomerServices,
  type CreatedPasskey,
  type GiftKeyResult,
  type GiftResult,
  type NewcomerServices,
  type OpenedAccount,
  type Prepared,
} from '@/components/newcomer/services'
import { LOCK_KEY, tabLock } from '@/components/newcomer/tabLock'
import { giftMark } from '@/components/newcomer/giftMark'
import {
  practiceHereAfterSignIn,
  renewQuietly,
  resetKeyAsks,
} from '@/components/newcomer/practiceHere'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'

const one = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'Line one.', startOffset: 0, endOffset: 9 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
}) as TipIntent
const two = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'Line two.', startOffset: 20, endOffset: 29 },
  amount: { cents: 200, display: '$2.00', short: '$2' },
  writer: 'Tomás Reyes',
}) as TipIntent
const gift = { cents: 500, display: '$5.00', short: '$5' }
const answer: Prepared = {
  create: 'challenge-1',
  mode: 'grant',
  gift,
  perTip: gift,
}

type Deferred<T> = {
  promise: Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}
function manual<T>() {
  const calls: Deferred<T>[] = []
  const fn = vi.fn((..._args: unknown[]) => {
    const d = deferred<T>()
    calls.push(d)
    return d.promise
  })
  return { fn, calls }
}
function memory() {
  const items = new Map<string, string>()
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  }
}
type Fakes = { [K in keyof NewcomerServices]-?: ReturnType<typeof vi.fn> }

function services(over: Partial<NewcomerServices> = {}) {
  return {
    support: () => 'yes' as const,
    prepare: vi.fn(async (): Promise<Prepared> => answer),
    // XLM's price at the press, USD.
    notePress: async () => 0.12,
    createPasskey: vi.fn(
      async (): Promise<CreatedPasskey> => ({ passkey: 'pk' })
    ),
    openAccount: vi.fn(
      async (): Promise<OpenedAccount> => ({ account: 'acct' })
    ),
    deviceKey: vi.fn(async () => ({ publicKey: 'dev-1', extractable: false })),
    grantGift: vi.fn(async (): Promise<GiftResult> => ({ ok: true })),
    registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => ({ ok: true })),
    giftKey: vi.fn(async () => ({ held: false }) as const),
    account: () => 'acct',
    forgetGiftKey: vi.fn(async () => {}),
    ...over,
  } as unknown as Fakes
}
function rig(
  over: Partial<NewcomerServices> = {},
  opts: { tab?: string; storage?: ReturnType<typeof memory> } = {}
) {
  const s = services(over)
  const ui = { open: vi.fn(), close: vi.fn() }
  const storage = opts.storage ?? memory()
  const flow = createFlow({
    services: s as unknown as NewcomerServices,
    ui,
    lock: tabLock(storage, opts.tab ?? 'tab-a', Date.now, () => null),
  })
  return { flow, services: s, ui, storage }
}
const flush = () => vi.advanceTimersByTimeAsync(0)
const flushN = async (n = 4) => {
  for (let i = 0; i < n; i++) await flush()
}
const phases: string[] = []
let unsubscribe: () => void = () => {}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    localStorage: memory(),
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  // The stamp the tests read: a browser without Web Locks (the Web Lock is
  // tested on its own, with its own lock manager).
  vi.stubGlobal('navigator', {})
  firstTipWriter.set({ phase: 'idle' })
  phases.length = 0
  unsubscribe = firstTip.subscribe(() => phases.push(firstTip.get().phase))
})
afterEach(() => {
  resetKeyAsks()
  unsubscribe()
  firstTip.setEnabled(process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey')
  installNewcomerServices(null)
  resetPageFlow()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('one tip, one account, one passkey: the edges', () => {
  it('a second signed-in press while a signed-in first tip opens replaces nothing, and the sheet shows what is sent', async () => {
    const gg = manual<GiftResult>()
    const r = rig({ grantGift: gg.fn })
    r.flow.open(one, { signedIn: true })
    await flush()
    r.flow.create()
    await flushN()
    const first = firstTip.get()
    const firstId = 'id' in first ? first.id : null
    // The bar calls openFirstTip(intent, { signedIn: true }) again for a
    // press on another line: practice money has still not started.
    r.flow.open(two, { signedIn: true })
    const view = r.flow.get().name
    const shown = r.flow.shown(two)
    r.flow.create()
    await flushN()
    const now = firstTip.get()
    const got = {
      view,
      shown: { line: shown.passage?.text, cents: shown.amount.cents },
      grantAsks: gg.fn.mock.calls.length,
      storeId: 'id' in now ? now.id : null,
      storeCents: now.phase === 'opening' ? now.amount.cents : null,
    }
    expect(got).toEqual({
      view: 'still-opening',
      shown: { line: 'Line one.', cents: 100 },
      grantAsks: 1,
      storeId: firstId,
      storeCents: 100,
    })
  })

  it('Try again while the first openAccount is still in flight: no sign-in that can say "not recognized", no second passkey', async () => {
    const oa = manual<OpenedAccount>()
    const si = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn, signInWithPasskey: si.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flushN()
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS)
    const atEnd = r.flow.get()
    r.flow.retry()
    const signInsWhileOpening = si.fn.mock.calls.length
    // The registration has not landed on the server yet.
    si.calls[0]?.reject(new NewcomerError('not-recognized'))
    await flushN()
    const afterSignIn = r.flow.get()
    r.flow.create()
    await flushN()
    // The first registration lands after all.
    oa.calls[0]!.resolve({ account: 'acct' })
    await flushN(6)
    const got = {
      atEnd,
      signInsWhileOpening,
      afterSignIn,
      passkeys: r.services.createPasskey.mock.calls.length,
      openAccountCalls: oa.fn.mock.calls.length,
      bar: firstTip.get().phase,
    }
    expect({ signInsWhileOpening, passkeys: got.passkeys }).toEqual({
      signInsWhileOpening: 0,
      passkeys: 1,
    })
  })

  it('openAccount answers "expired": Try again does not replay the same used registration for ever', async () => {
    const r = rig({
      openAccount: vi.fn(() => Promise.reject(new NewcomerError('expired'))),
      signInWithPasskey: vi.fn(async () => ({ account: 'acct' })),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flushN()
    const first = r.flow.get()
    const signsIn = r.flow.retrySignsIn()
    for (let i = 0; i < 3; i++) {
      r.flow.retry()
      await flushN()
    }
    const got = {
      first,
      signsIn,
      after3: r.flow.get(),
      openAccountCalls: r.services.openAccount.mock.calls.length,
      signIns: r.services.signInWithPasskey.mock.calls.length,
      prepares: r.services.prepare.mock.calls.length,
    }
    expect(got.openAccountCalls).toBeLessThanOrEqual(1)
  })

  it('sign-out while the account opens: the next person is not told "another tab", and the last press does not come back', async () => {
    const storage = memory()
    vi.stubGlobal('window', {
      localStorage: storage,
      addEventListener: () => {},
      removeEventListener: () => {},
    })
    const opens = vi.spyOn(sheetStack, 'open').mockReturnValue(true)
    vi.spyOn(sheetStack, 'close').mockReturnValue(true as never)
    // Sign-out runs the newcomer cleanups only with the path on.
    firstTip.setEnabled(true)
    const oa = manual<OpenedAccount>()
    const s = services({ openAccount: oa.fn })
    installNewcomerServices(s as never)
    resetPageFlow()
    const before = pageFlow(s as never)
    before.open(one)
    await flush()
    before.create()
    await flushN()
    const barBefore = firstTip.get().phase
    const { cleanups } = await import('@/shell/signOut/newcomer')
    for (const c of cleanups) await c.run({ unfinished: [] })
    const next = pageFlow(s as never)
    next.open(two)
    await flushN()
    next.create()
    const nextView = next.get().name
    const opensBefore = opens.mock.calls.length
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS)
    const reopened = opens.mock.calls
      .slice(opensBefore)
      .map((c) => (c[1] as { intent?: TipIntent })?.intent?.passage?.text)
    // The next person's own press may come back at its own end; the last
    // person's never does.
    expect(barBefore).toBe('opening')
    expect(nextView).toBe('prompting')
    expect(reopened).not.toContain('Line one.')
  })

  it('a sheet closed while its challenge is still on its way gives it back when it ages, and nothing renews it after', async () => {
    const first = deferred<Prepared>()
    const prepare = vi.fn(() =>
      prepare.mock.calls.length === 1 ? first.promise : Promise.resolve(answer)
    )
    const dispose = vi.fn()
    const r = rig({ prepare, dispose })
    r.flow.open(one)
    r.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    first.resolve(answer)
    await flushN()
    await vi.advanceTimersByTimeAsync(3 * PREPARED_MAX_MS + 1_000)
    const got = {
      prepares: prepare.mock.calls.length,
      disposes: dispose.mock.calls.length,
      heldWhileClosed: r.flow.prepared() !== null,
    }
    expect(got).toEqual({ prepares: 1, disposes: 1, heldWhileClosed: false })
  })

  it('the store ends an untaken ready at READY_WAIT_MS from its write as not sent, and a late handed() takes nothing', async () => {
    firstTipWriter.set({
      phase: 'ready',
      pressedAt: Date.now(),
      id: 'first-tip-9',
      articleId: 'a1',
      passage: one.passage,
      amount: one.amount,
    })
    // A bar that saw it one render later starts its own READY_WAIT_MS then.
    await vi.advanceTimersByTimeAsync(READY_WAIT_MS)
    const atStoreEnd = firstTip.get().phase
    const ret = (firstTip.handed as (id: string) => unknown)('first-tip-9')
    const got = {
      atStoreEnd,
      handedReturns: ret === undefined ? 'undefined' : ret,
      afterHanded: firstTip.get().phase,
      phases: [...phases],
      held: firstTipUnderWay(),
    }
    expect(got).toEqual({
      atStoreEnd: 'refused',
      handedReturns: false,
      afterHanded: 'refused',
      phases: ['ready', 'refused'],
      held: false,
    })
  })

  it.each([
    ['3 min 59 s old', 0, FIRST_TIP_FOR_MS - 1_000, true, 'handed'],
    ['four minutes old', 0, FIRST_TIP_FOR_MS, false, 'refused'],
    [
      'four minutes old, and ready for only ten seconds of them',
      FIRST_TIP_FOR_MS - 10_000,
      10_000,
      false,
      'refused',
    ],
    ['made after the time the clock shows now', 0, -1, false, 'refused'],
  ])(
    'a ready tip on a phone whose timers sleep with it, the press %s',
    (_name, before, slept, taken, phase) => {
      firstTipWriter.set({
        phase: 'ready',
        pressedAt: Date.now() - before,
        id: 'first-tip-10',
        articleId: 'a1',
        passage: one.passage,
        amount: one.amount,
      })
      vi.setSystemTime(Date.now() + slept)
      expect(firstTip.handed('first-tip-10')).toBe(taken)
      expect(firstTip.get()).toMatchObject({
        phase,
        ...(taken ? {} : { notSent: true }),
      })
    }
  )

  it("the store's own ends: unsent, and at the opening limit not known whether the account opened", async () => {
    firstTipWriter.set({
      phase: 'opening',
      id: 'o1',
      articleId: 'a1',
      passage: null,
      amount: one.amount,
      detail: '',
    })
    await vi.advanceTimersByTimeAsync(OPENING_LIMIT_MS)
    const atOpening = firstTip.get()
    firstTipWriter.set({
      phase: 'ready',
      pressedAt: Date.now(),
      id: 'r1',
      articleId: 'a1',
      passage: null,
      amount: one.amount,
    })
    await vi.advanceTimersByTimeAsync(READY_WAIT_MS)
    expect({ atOpening, atReady: firstTip.get() }).toEqual({
      atOpening: {
        phase: 'refused',
        id: 'o1',
        articleId: 'a1',
        notSent: true,
        unconfirmed: true,
      },
      atReady: { phase: 'refused', id: 'r1', articleId: 'a1', notSent: true },
    })
  })

  it('an opening that nothing ends is ended by the store at OPENING_LIMIT_MS', async () => {
    firstTipWriter.set({
      phase: 'opening',
      id: 'orphan',
      articleId: 'a1',
      passage: null,
      amount: one.amount,
      detail: '',
    })
    await vi.advanceTimersByTimeAsync(OPENING_LIMIT_MS - 1)
    const justBefore = firstTipUnderWay()
    await vi.advanceTimersByTimeAsync(1)
    const got = {
      justBefore,
      after: firstTip.get().phase,
      held: firstTipUnderWay(),
    }
    expect(got).toEqual({ justBefore: true, after: 'refused', held: false })
  })

  it('new accounts paused: after Not now, the next press starts fresh', async () => {
    const r = rig({
      openAccount: vi.fn(() =>
        Promise.reject(new NewcomerError('accounts-paused'))
      ),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flushN()
    r.flow.dismiss()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    r.flow.open(two)
    await flushN()
    r.flow.retry()
    await flushN()
    const got = {
      view: r.flow.get(),
      openAccountCalls: r.services.openAccount.mock.calls.length,
      passkeys: r.services.createPasskey.mock.calls.length,
    }
    expect(got.view).toEqual({ name: 'start', note: null })
    expect(r.services.prepare).toHaveBeenCalledTimes(2)
  })

  it("a key ask whose wait ended (its time ran out) ends the call it left behind: that call's signal is aborted", async () => {
    const clock = {
      now: () => 0,
      wait: async () => {},
      // The wait's end comes at once.
      after: async () => {},
    }
    const signals: AbortSignal[] = []
    const s = {
      registerGiftKey: vi.fn((input?: { signal?: AbortSignal }) => {
        if (input?.signal) signals.push(input.signal)
        return new Promise<GiftKeyResult>(() => {})
      }),
      giftKey: vi.fn(async () => ({ held: true, endsAt: -1 }) as const),
      account: () => 'acct',
      forgetGiftKey: vi.fn(async () => {}),
    }
    giftMark.set('acct')
    const result = await renewQuietly(s, clock)
    expect({ result, aborted: signals.map((x) => x.aborted) }).toEqual({
      result: 'not-renewed',
      aborted: [true],
    })
  })

  it('a key ask during a quiet renewal waits for it, then asks for its own key only if the renewal registered none: never two at once', async () => {
    const clock = {
      now: () => 0,
      wait: async () => {},
      after: () => new Promise<void>(() => {}),
    }
    let finishRenewal: (r: GiftKeyResult) => void = () => {}
    const calls: { renewOnly?: boolean }[] = []
    let inFlight = 0
    let most = 0
    const s = {
      registerGiftKey: vi.fn(async (input?: { renewOnly?: boolean }) => {
        calls.push({ renewOnly: input?.renewOnly })
        inFlight += 1
        most = Math.max(most, inFlight)
        try {
          if (input?.renewOnly)
            return await new Promise<GiftKeyResult>((r) => (finishRenewal = r))
          return { ok: true } as GiftKeyResult
        } finally {
          inFlight -= 1
        }
      }),
      giftKey: vi.fn(async () => ({ held: true, endsAt: -1 }) as const),
      account: () => 'acct',
      forgetGiftKey: vi.fn(async () => {}),
    }
    giftMark.set('acct')
    const renewing = renewQuietly(s, clock)
    await Promise.resolve()
    await Promise.resolve()
    const pressed = practiceHereAfterSignIn(s, clock).run()
    await Promise.resolve()
    const whileRenewing = calls.length
    // The renewal could not be proven: nothing registered.
    finishRenewal({ ok: false, reason: 'refused' })
    await renewing
    await pressed
    expect({ whileRenewing, calls, most }).toEqual({
      whileRenewing: 1,
      calls: [{ renewOnly: true }, { renewOnly: false }],
      most: 1,
    })
  })

  it('the mark: absent, another account, no account, or forged for this account', async () => {
    const clock = {
      now: () => 0,
      wait: async () => {},
      after: () => new Promise<void>(() => {}),
    }
    const svc = (account: string | null) => ({
      registerGiftKey: vi.fn(
        async (): Promise<GiftKeyResult> => ({ ok: true })
      ),
      giftKey: vi.fn(async () => ({ held: true, endsAt: -1 }) as const),
      account: () => account,
      forgetGiftKey: vi.fn(async () => {}),
    })
    const out: Record<string, unknown> = {}
    giftMark.clear()
    let s = svc('acct')
    out.absent = [await renewQuietly(s, clock), s.registerGiftKey.mock.calls]
    giftMark.set('acct-other')
    s = svc('acct')
    out.otherAccount = [
      await renewQuietly(s, clock),
      s.registerGiftKey.mock.calls,
    ]
    giftMark.set('acct')
    s = svc(null)
    out.signedOut = [await renewQuietly(s, clock), s.registerGiftKey.mock.calls]
    // Forged in storage to match the signed-in account.
    window.localStorage.setItem('qt:practice-key-here', 'acct')
    s = svc('acct')
    out.forged = [await renewQuietly(s, clock), s.registerGiftKey.mock.calls]
    expect(out).toEqual({
      absent: ['never-had', []],
      otherAccount: ['never-had', []],
      signedOut: ['never-had', []],
      // The call names no account: the session's own account only (its
      // one argument is the wait's end).
      forged: [
        'renewed',
        [
          [
            {
              signal: expect.any(AbortSignal),
              reader: 'acct',
              renewOnly: true,
            },
          ],
        ],
      ],
    })
  })

  it('the sheet opened again during the sign-in prompt of Try again keeps the prompt', async () => {
    const si = manual<OpenedAccount>()
    const r = rig({
      openAccount: vi.fn(() => Promise.reject(new NewcomerError('network'))),
      signInWithPasskey: si.fn,
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flushN()
    // The first Try again sends the registration once more: no answer.
    r.flow.retry()
    await flushN()
    r.flow.retry()
    r.flow.open(two)
    const view = r.flow.get()
    r.flow.retry()
    r.flow.create()
    si.calls[0]!.resolve({ account: 'acct' })
    await flushN()
    const ready = firstTip.get()
    const got = {
      view,
      signIns: si.fn.mock.calls.length,
      passkeys: r.services.createPasskey.mock.calls.length,
      ready:
        ready.phase === 'ready'
          ? { line: ready.passage?.text, cents: ready.amount.cents }
          : ready.phase,
    }
    expect(got).toEqual({
      view: { name: 'prompting' },
      signIns: 1,
      passkeys: 1,
      ready: { line: 'Line one.', cents: 100 },
    })
  })

  it('a lock left by a page that never fired pagehide (a crash) still says "another tab" for a while', async () => {
    const storage = memory()
    storage.setItem(LOCK_KEY, JSON.stringify({ tab: 'gone', at: Date.now() }))
    const r = rig({}, { tab: 'new', storage })
    r.flow.open(one)
    await flush()
    r.flow.create()
    const at0 = r.flow.get().name
    expect(at0).toBe('other-tab')
  })
})

describe('an expired registration with no sign-in in the services', () => {
  it('tries nothing on Try again: no replay, and never a second passkey', async () => {
    const r = rig({
      openAccount: vi.fn(() => Promise.reject(new NewcomerError('expired'))),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flushN()
    expect(r.flow.get()).toEqual({ name: 'account-failed', reason: 'expired' })
    expect(r.flow.retrySignsIn()).toBe(false)
    for (let i = 0; i < 3; i++) {
      r.flow.retry()
      await flushN()
    }
    expect({
      view: r.flow.get(),
      opens: r.services.openAccount.mock.calls.length,
      passkeys: r.services.createPasskey.mock.calls.length,
      prepares: r.services.prepare.mock.calls.length,
    }).toEqual({
      view: { name: 'account-failed', reason: 'expired' },
      opens: 1,
      passkeys: 1,
      prepares: 1,
    })
  })
})

describe('sign-out while a first tip is opening', () => {
  it('leaves the store idle for the next person: no "not sent", no sheet for the last tip', async () => {
    vi.stubGlobal('window', {
      localStorage: memory(),
      addEventListener: () => {},
      removeEventListener: () => {},
    })
    const opens = vi.spyOn(sheetStack, 'open').mockReturnValue(true)
    vi.spyOn(sheetStack, 'close').mockReturnValue(true as never)
    const oa = manual<OpenedAccount>()
    const s = services({ openAccount: oa.fn })
    installNewcomerServices(s as never)
    resetPageFlow()
    const flow = pageFlow(s as never)
    flow.open(one)
    await flush()
    flow.create()
    await flushN()
    expect(firstTip.get().phase).toBe('opening')
    // The page's flow alone, stopped, ends its tip in the store.
    resetPageFlow()
    expect(firstTip.get()).toEqual({ phase: 'idle' })
    const opensAfter = opens.mock.calls.length
    // Its account answers late, and its limit would have passed.
    oa.calls[0]!.resolve({ account: 'acct' })
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS + 30_000)
    expect(firstTip.get()).toEqual({ phase: 'idle' })
    expect(opens.mock.calls.length).toBe(opensAfter)
  })
})

describe('sign-out with the first-tip path off', () => {
  it('runs none of the newcomer cleanups', async () => {
    firstTip.setEnabled(false)
    firstTipWriter.set({
      phase: 'opening',
      id: 'first-tip-9',
      articleId: 'a1',
      passage: null,
      amount: { cents: 100, display: '$1.00', short: '$1' },
      detail: 'Opening your account',
    })
    const { cleanups } = await import('@/shell/signOut/newcomer')
    for (const c of cleanups) await c.run({ unfinished: [] } as never)
    // Nothing of the first tip ran: its state is as it was.
    expect(firstTip.get().phase).toBe('opening')
  })
})
