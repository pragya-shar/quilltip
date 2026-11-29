import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import {
  HANDED_LIMIT_MS,
  READY_WAIT_MS,
  SLOW_AFTER_MS,
  firstTip,
  firstTipUnderWay,
  firstTipWriter,
} from '@/shell/firstTip'
import { tipFromPracticeHere as pressSignedIn } from '@/shell/firstTipBar'
import {
  createFlow,
  DISPOSE_AFTER_MS,
  FLOW_LIMIT_MS,
  PENDING_RETRY_MS,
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
import {
  LOCK_KEY,
  LOCK_MAX_MS,
  LOCK_RENEW_MS,
  LOCK_STALE_MS,
  tabLock,
} from '@/components/newcomer/tabLock'
import { giftMark } from '@/components/newcomer/giftMark'
import { renewQuietly } from '@/components/newcomer/practiceHere'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import { words } from '@/components/newcomer/words'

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
/** A service call the test answers by hand, one deferred per call. */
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

/** The services as the tests read them: every call a mock. */
type Fakes = {
  [K in keyof NewcomerServices]-?: ReturnType<typeof vi.fn>
}

function rig(
  over: Partial<NewcomerServices> = {},
  opts: { tab?: string; storage?: ReturnType<typeof memory> } = {}
) {
  const services = {
    support: () => 'yes' as const,
    prepare: vi.fn(
      async (): Promise<Prepared> => ({
        create: 'challenge-1',
        mode: 'grant',
        gift,
        perTip: gift,
      })
    ),
    createPasskey: vi.fn(
      async (): Promise<CreatedPasskey> => ({
        passkey: 'pk',
      })
    ),
    openAccount: vi.fn(
      async (): Promise<OpenedAccount> => ({
        account: 'acct',
      })
    ),
    deviceKey: vi.fn(async () => ({ publicKey: 'dev-1', extractable: false })),
    grantGift: vi.fn(async (): Promise<GiftResult> => ({ ok: true })),
    registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => ({ ok: true })),
    giftKey: vi.fn(async () => ({ held: false }) as const),
    account: () => 'acct',
    forgetGiftKey: vi.fn(async () => {}),
    ...over,
  } as unknown as Fakes
  const ui = { open: vi.fn(), close: vi.fn() }
  const storage = opts.storage ?? memory()
  const flow = createFlow({
    services: services as unknown as NewcomerServices,
    ui,
    lock: tabLock(storage, opts.tab ?? 'tab-a'),
  })
  return { flow, services, ui, storage }
}

const flush = () => vi.advanceTimersByTimeAsync(0)
const phases: string[] = []
let unsubscribe: () => void = () => {}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { localStorage: memory() })
  firstTipWriter.set({ phase: 'idle' })
  phases.length = 0
  unsubscribe = firstTip.subscribe(() => {
    const s = firstTip.get()
    phases.push(s.phase)
  })
})
afterEach(() => {
  unsubscribe()
  installNewcomerServices(null)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('nothing before the press, nothing after a cancel', () => {
  it('opening the sheet (twice, as StrictMode does) creates, grants and sends nothing', async () => {
    const r = rig()
    r.flow.open(one)
    r.flow.dismiss()
    r.flow.open(one)
    await flush()
    expect({
      view: r.flow.get(),
      prepare: r.services.prepare.mock.calls.length,
      createPasskey: r.services.createPasskey.mock.calls.length,
      openAccount: r.services.openAccount.mock.calls.length,
      deviceKey: r.services.deviceKey.mock.calls.length,
      grantGift: r.services.grantGift.mock.calls.length,
      bar: firstTip.get().phase,
      stored: [...r.storage.items.keys()],
      mark: giftMark.had('acct'),
    }).toEqual({
      view: { name: 'start', note: null },
      prepare: 1,
      createPasskey: 0,
      openAccount: 0,
      deviceKey: 0,
      grantGift: 0,
      bar: 'idle',
      stored: [],
      mark: false,
    })
  })

  it('a cancelled prompt leaves no account, grant, tip, lock or mark, and the next press is a clean first press', async () => {
    const cp = manual<CreatedPasskey>()
    const r = rig({ createPasskey: cp.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    cp.calls[0]!.reject(new NewcomerError('cancelled'))
    await flush()
    const afterCancel = {
      view: r.flow.get(),
      openAccount: r.services.openAccount.mock.calls.length,
      deviceKey: r.services.deviceKey.mock.calls.length,
      grantGift: r.services.grantGift.mock.calls.length,
      bar: firstTip.get().phase,
      barPhasesSeen: [...phases],
      stored: [...r.storage.items.keys()],
      mark: giftMark.had('acct'),
    }
    expect(afterCancel).toEqual({
      view: { name: 'start', note: 'cancelled' },
      openAccount: 0,
      deviceKey: 0,
      grantGift: 0,
      bar: 'idle',
      barPhasesSeen: [],
      stored: [],
      mark: false,
    })
    r.flow.create()
    cp.calls[1]!.resolve({ passkey: 'pk' })
    await flush()
    await flush()
    expect({
      prompts: cp.fn.mock.calls.length,
      openAccount: r.services.openAccount.mock.calls.length,
      grantGift: r.services.grantGift.mock.calls.length,
      bar: firstTip.get().phase,
      mark: giftMark.had('acct'),
    }).toEqual({
      prompts: 2,
      openAccount: 1,
      grantGift: 1,
      bar: 'ready',
      mark: true,
    })
  })
})

describe('one press, at most one account, one grant request, one tip', () => {
  it('a double press makes one prompt', async () => {
    const cp = manual<CreatedPasskey>()
    const r = rig({ createPasskey: cp.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    r.flow.create()
    expect(cp.fn).toHaveBeenCalledTimes(1)
    expect(r.flow.get()).toEqual({ name: 'prompting' })
  })

  it('the sheet opened again while the system prompt is up keeps "prompting", and a press there makes no second prompt', async () => {
    const cp = manual<CreatedPasskey>()
    const r = rig({ createPasskey: cp.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    // The sheet's open effect runs again (a remount, or a second
    // openFirstTip for the same page) while the prompt is up.
    r.flow.open(one)
    const viewAfterReopen = r.flow.get()
    r.flow.create()
    expect({ viewAfterReopen, prompts: cp.fn.mock.calls.length }).toEqual({
      viewAfterReopen: { name: 'prompting' },
      prompts: 1,
    })
  })

  it('the 30 s limit with the account still opening, then Try again: one openAccount call at a time', async () => {
    const oa = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    expect(oa.fn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS)
    expect(r.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    r.flow.retry()
    await flush()
    expect({ openAccountInFlight: oa.fn.mock.calls.length }).toEqual({
      openAccountInFlight: 1,
    })
  })

  it('the account opens after the 30 s limit: the sheet stops saying it did not open', async () => {
    const oa = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS)
    oa.calls[0]!.resolve({ account: 'acct' })
    await flush()
    // The account is open (and, live, signed in): the sheet no longer says
    // it did not open.
    expect({ view: r.flow.get().name }).toEqual({ view: 'refused' })
  })

  it('after the late account and "Not now", the next press asks for its gift', async () => {
    const oa = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS)
    oa.calls[0]!.resolve({ account: 'acct' })
    await flush()
    r.flow.dismiss()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    // Signed in now, practice money never started: the bar opens the same
    // start, and its press asks for the gift.
    r.flow.open(one, { signedIn: true })
    expect(r.flow.get()).toEqual({ name: 'refused', reason: 'network' })
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      grantRequests: r.services.grantGift.mock.calls.length,
      passkeys: r.services.createPasskey.mock.calls.length,
      bar: firstTip.get().phase,
    }).toEqual({ grantRequests: 1, passkeys: 1, bar: 'ready' })
  })

  it('the limit fires with the grant in flight; the first grant lands late; Try again gives one ready, for the line and amount shown', async () => {
    const gg = manual<GiftResult>()
    const r = rig({ grantGift: gg.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await flush()
    expect(gg.fn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS)
    expect(r.flow.get()).toEqual({ name: 'refused', reason: 'network' })
    // The first request succeeds late on the server.
    gg.calls[0]!.resolve({ ok: true })
    await flush()
    const afterLate = firstTip.get().phase
    // The sheet reopened for this press: another press on the page meanwhile.
    r.flow.open(two)
    r.flow.retry()
    await flush()
    await flush()
    // The server replays the same grant for the same device key.
    gg.calls[1]!.resolve({ ok: true })
    await flush()
    const ready = firstTip.get()
    expect({
      afterLate,
      readyTransitions: phases.filter((p) => p === 'ready').length,
      grantRequests: gg.fn.mock.calls.length,
      sameKey: gg.fn.mock.calls.map(
        (c) => (c[0] as { devicePublicKey: string }).devicePublicKey
      ),
      prompts: r.services.createPasskey.mock.calls.length,
      accounts: r.services.openAccount.mock.calls.length,
      ready:
        ready.phase === 'ready'
          ? { amount: ready.amount.cents, line: ready.passage?.text }
          : ready.phase,
    }).toEqual({
      afterLate: 'refused',
      readyTransitions: 1,
      grantRequests: 2,
      sameKey: ['dev-1', 'dev-1'],
      prompts: 1,
      accounts: 1,
      // Try again sends the tip the sheet showed when it said "Try again:
      // tip $X": the second press ($2, line two).
      ready: { amount: 200, line: 'Line two.' },
    })
  })

  it('Try again asks deviceKey() again, and an extractable key is refused', async () => {
    let n = 0
    const r = rig({
      deviceKey: vi.fn(async () => ({
        publicKey: `dev-${++n}`,
        extractable: n > 1,
      })),
      grantGift: vi
        .fn()
        .mockRejectedValueOnce(new NewcomerError('network'))
        .mockResolvedValueOnce({ ok: true }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect(
      r.services.grantGift.mock.calls.map(
        (c) => (c[0] as { devicePublicKey: string }).devicePublicKey
      )
    ).toEqual(['dev-1'])
    // A key that script can read is not offered for the gift.
    expect(r.flow.get()).toEqual({ name: 'refused', reason: 'device' })
    expect(firstTip.get().phase).toBe('refused')
  })

  it('the sheet closed and reopened mid-flow, twice: "still opening", and the tip that goes is the first press', async () => {
    const oa = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    r.flow.open(two)
    const v1 = r.flow.get()
    r.flow.dismiss()
    r.flow.open(two)
    const v2 = r.flow.get()
    r.flow.dismiss()
    oa.calls[0]!.resolve({ account: 'acct' })
    await flush()
    await flush()
    const ready = firstTip.get()
    expect({
      v1: v1.name,
      v2: v2.name,
      prompts: r.services.createPasskey.mock.calls.length,
      accounts: oa.fn.mock.calls.length,
      grants: r.services.grantGift.mock.calls.length,
      ready:
        ready.phase === 'ready'
          ? { amount: ready.amount.cents, line: ready.passage?.text }
          : ready.phase,
    }).toEqual({
      v1: 'still-opening',
      v2: 'still-opening',
      prompts: 1,
      accounts: 1,
      grants: 1,
      ready: { amount: 100, line: 'Line one.' },
    })
  })

  it('a second tab: no prompt there while the first tab runs', async () => {
    const storage = memory()
    const cp = manual<CreatedPasskey>()
    const oa = manual<OpenedAccount>()
    const a = rig(
      { createPasskey: cp.fn, openAccount: oa.fn },
      { tab: 'a', storage }
    )
    const b = rig({}, { tab: 'b', storage })
    a.flow.open(one)
    b.flow.open(one)
    await flush()
    a.flow.create()
    // A's system prompt stays up longer than the stale age: the lock is
    // renewed while held.
    await vi.advanceTimersByTimeAsync(LOCK_STALE_MS + 10_000)
    b.flow.create()
    const bWhilePrompt = b.flow.get().name
    cp.calls[0]!.resolve({ passkey: 'pk' })
    await flush()
    // A is opening its account for longer than the stale age: the lock is
    // renewed while held (A's own 30 s end is not reached yet: 25 s here).
    await vi.advanceTimersByTimeAsync(25_000)
    b.flow.open(one)
    b.flow.create()
    const bWhileOpening = b.flow.get().name
    oa.calls[0]!.resolve({ account: 'acct' })
    await flush()
    await flush()
    expect({
      bWhilePrompt,
      bWhileOpening,
      bPrompts: b.services.createPasskey.mock.calls.length,
      aReady: firstTip.get().phase,
      lockAfterA: storage.items.has(LOCK_KEY),
    }).toEqual({
      bWhilePrompt: 'other-tab',
      bWhileOpening: 'other-tab',
      bPrompts: 0,
      aReady: 'ready',
      lockAfterA: false,
    })
  })

  it('a reload mid-flow: the page that goes releases the lock, and the new page is not told "another tab"', async () => {
    const storage = memory()
    const handlers: (() => void)[] = []
    vi.stubGlobal('window', {
      localStorage: storage,
      addEventListener: (type: string, run: () => void) => {
        if (type === 'pagehide') handlers.push(run)
      },
      removeEventListener: () => {},
    })
    const oa = manual<OpenedAccount>()
    resetPageFlow()
    const before = pageFlow(rig({ openAccount: oa.fn }).services as never)
    before.open(one)
    await flush()
    before.create()
    await flush()
    expect(storage.items.has(LOCK_KEY)).toBe(true)
    // The page goes (a reload).
    for (const run of handlers) run()
    expect(storage.items.has(LOCK_KEY)).toBe(false)
    resetPageFlow()
    const after = pageFlow(rig().services as never)
    after.open(one)
    await flush()
    after.create()
    expect(after.get().name).toBe('prompting')
    resetPageFlow()
  })

  it('a lock stamped in the future (clock moved back, or a corrupt value) blocks for no longer than LOCK_STALE_MS', async () => {
    const storage = memory()
    storage.setItem(
      LOCK_KEY,
      JSON.stringify({ tab: 'x', at: Date.now() + 365 * 24 * 3600_000 })
    )
    const r = rig({}, { tab: 'here', storage })
    r.flow.open(one)
    await flush()
    await vi.advanceTimersByTimeAsync(LOCK_STALE_MS * 2)
    r.flow.create()
    expect(r.flow.get().name).toBe('prompting')
  })
})

describe('the waits and their races', () => {
  it('slow words at 8 s, the end at 30 s, each once; nothing after', async () => {
    const oa = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS)
    const at8 = firstTip.get()
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS - SLOW_AFTER_MS)
    const at30 = firstTip.get().phase
    const opensAt30 = r.ui.open.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect({
      at8: at8.phase === 'opening' ? at8.detail : at8.phase,
      at30,
      opensAt30,
      opensLater: r.ui.open.mock.calls.length,
      lock: [...r.storage.items.keys()],
    }).toEqual({
      at8: words.slow,
      at30: 'refused',
      opensAt30: 1,
      opensLater: 1,
      lock: [],
    })
  })

  it('a grant that stays pending: asked every 3 s, stopped by the 30 s end, never ready after it', async () => {
    const r = rig({
      grantGift: vi.fn(async () => ({ ok: 'pending' }) as const),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS)
    const asksAt30 = r.services.grantGift.mock.calls.length
    const at30 = firstTip.get().phase
    await vi.advanceTimersByTimeAsync(60_000)
    expect({
      asksAt30Max: asksAt30 <= FLOW_LIMIT_MS / PENDING_RETRY_MS + 1,
      at30,
      asksAfter: r.services.grantGift.mock.calls.length - asksAt30,
      view: r.flow.get(),
    }).toEqual({
      asksAt30Max: true,
      at30: 'refused',
      asksAfter: 0,
      view: { name: 'refused', reason: 'network' },
    })
  })

  it('after ready the 30 s end never fires: no refusal over a tip the bar may be sending', async () => {
    const r = rig()
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await flush()
    const ready = firstTip.get()
    if (ready.phase !== 'ready') throw new Error(`not ready: ${ready.phase}`)
    firstTip.handed(ready.id)
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS + HANDED_LIMIT_MS)
    expect({
      phases: [...phases],
      opens: r.ui.open.mock.calls.length,
      view: r.flow.get().name,
    }).toEqual({
      phases: ['opening', 'ready', 'handed', 'idle'],
      opens: 0,
      view: 'away',
    })
  })

  it('a ready tip no bar takes (the reader left the article) stops holding the figures within READY_WAIT_MS', async () => {
    const r = rig()
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await flush()
    expect(firstTip.get().phase).toBe('ready')
    await vi.advanceTimersByTimeAsync(READY_WAIT_MS + HANDED_LIMIT_MS + 60_000)
    expect({
      phase: firstTip.get().phase,
      figuresHeld: firstTipUnderWay(),
    }).toEqual({ phase: 'refused', figuresHeld: false })
  })

  it('settled, dropped and handed for an old id change nothing; settled twice is harmless', () => {
    firstTipWriter.set({
      phase: 'ready',
      id: 'new',
      articleId: 'a1',
      passage: null,
      amount: one.amount,
    })
    firstTip.handed('old')
    firstTip.dropped('old')
    firstTip.settled('old')
    const s1 = firstTip.get().phase
    firstTip.handed('new')
    firstTip.settled('new')
    firstTip.settled('new')
    firstTip.dropped('new')
    expect({ s1, end: firstTip.get().phase }).toEqual({
      s1: 'ready',
      end: 'idle',
    })
  })

  it('a signed-in press while a first tip is ready does not replace it', async () => {
    installNewcomerServices({
      registerGiftKey: () => new Promise<GiftKeyResult>(() => {}),
    } as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    firstTipWriter.set({
      phase: 'ready',
      id: 'first-tip-1',
      articleId: 'a1',
      passage: one.passage,
      amount: one.amount,
    })
    const took = pressSignedIn(two)
    const now = firstTip.get()
    expect({ took, id: 'id' in now ? now.id : null }).toEqual({
      took: false,
      id: 'first-tip-1',
    })
  })
})

describe('nothing of a first tip outlives a sign-out', () => {
  it("after sign-out (no reload), the next person's signed-out press starts fresh, not on the last account's refusal", async () => {
    const r = rig({
      grantGift: vi.fn(() => Promise.reject(new NewcomerError('network'))),
    })
    installNewcomerServices(r.services as never)
    resetPageFlow()
    const flow = pageFlow(r.services as never)
    flow.open(one)
    await flush()
    flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(flow.get()).toEqual({ name: 'refused', reason: 'network' })
    // The shell's sign-out runs the newcomer package's cleanups.
    const { cleanups } = await import('@/shell/signOut/newcomer')
    for (const c of cleanups) await c.run({ unfinished: [] })
    // Another person, signed out, presses a line on the same page.
    const next = pageFlow(r.services as never)
    next.open(two)
    await flush()
    expect({
      view: next.get().name,
      prepares: r.services.prepare.mock.calls.length,
    }).toEqual({ view: 'start', prepares: 2 })
    resetPageFlow()
  })
})

describe('sign-out clears the mark and ends a tip under way', () => {
  it('the sign-out cleanups clear the practice key mark and end a first tip under way', async () => {
    giftMark.set('acct')
    firstTipWriter.set({
      phase: 'handed',
      id: 'first-tip-1',
      articleId: 'a1',
    })
    const { cleanups } = await import('@/shell/signOut/newcomer')
    for (const c of cleanups) await c.run({ unfinished: [] })
    expect({ mark: giftMark.had('acct'), held: firstTipUnderWay() }).toEqual({
      mark: false,
      held: false,
    })
  })
})

describe('Try again takes the tab lock', () => {
  it('Try again while another tab is making an account: told so, nothing asked', async () => {
    const storage = memory()
    const a = rig(
      { grantGift: vi.fn(() => Promise.reject(new NewcomerError('network'))) },
      { tab: 'a', storage }
    )
    a.flow.open(one)
    await flush()
    a.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(a.flow.get()).toEqual({ name: 'refused', reason: 'network' })
    const cp = manual<CreatedPasskey>()
    const b = rig({ createPasskey: cp.fn }, { tab: 'b', storage })
    b.flow.open(one)
    await flush()
    b.flow.create()
    const grantsBefore = a.services.grantGift.mock.calls.length
    a.flow.retry()
    await flush()
    expect({
      a: a.flow.get().name,
      grants: a.services.grantGift.mock.calls.length - grantsBefore,
    }).toEqual({ a: 'other-tab', grants: 0 })
  })
})

describe('the practice key renewed out of sight', () => {
  it('with the mark set and no key held here for this account, a quiet renewal does nothing', async () => {
    giftMark.set('acct')
    const services = {
      registerGiftKey: vi.fn(
        async (): Promise<GiftKeyResult> => ({ ok: true })
      ),
      giftKey: vi.fn(async () => ({ held: false }) as const),
      account: () => 'acct',
      forgetGiftKey: vi.fn(async () => {}),
    }
    const clock = {
      now: () => 0,
      wait: async () => {},
      after: () => new Promise<void>(() => {}),
    }
    expect(await renewQuietly(services, clock)).toBe('not-held')
    expect(services.registerGiftKey).not.toHaveBeenCalled()
  })
})

describe('Try again after an unknown outcome: never a second passkey', () => {
  const unknownAccount = async (over: Partial<NewcomerServices>) => {
    const r = rig({
      openAccount: vi.fn(() => Promise.reject(new NewcomerError('network'))),
      ...over,
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    // The first Try again sends the same registration once more, with no
    // prompt; it has no answer again.
    expect(r.flow.retrySignsIn()).toBe(false)
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    expect(r.services.openAccount).toHaveBeenCalledTimes(2)
    return r
  }

  it('the registration sent once more opens the account: no sign-in prompt', async () => {
    const signInWithPasskey = vi.fn(async () => ({ account: 'acct' }))
    const r = rig({
      openAccount: vi
        .fn()
        .mockRejectedValueOnce(new NewcomerError('network'))
        .mockResolvedValueOnce({ account: 'acct' }),
      signInWithPasskey,
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.retrySignsIn()).toBe(false)
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      passkeys: r.services.createPasskey.mock.calls.length,
      opens: r.services.openAccount.mock.calls.length,
      signIns: signInWithPasskey.mock.calls.length,
      bar: firstTip.get().phase,
    }).toEqual({ passkeys: 1, opens: 2, signIns: 0, bar: 'ready' })
  })

  it('an expired registration is not sent again: Try again signs in', async () => {
    const signInWithPasskey = vi.fn(async () => ({ account: 'acct' }))
    const r = rig({
      openAccount: vi.fn(() => Promise.reject(new NewcomerError('expired'))),
      signInWithPasskey,
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.retrySignsIn()).toBe(true)
    r.flow.retry()
    expect(signInWithPasskey).toHaveBeenCalledTimes(1)
    expect(r.services.openAccount).toHaveBeenCalledTimes(1)
  })

  it('signs in with the passkey just made, then asks for the gift', async () => {
    const r = await unknownAccount({
      signInWithPasskey: vi.fn(async () => ({ account: 'acct' })),
    })
    r.flow.retry()
    // The sign-in prompt is called inside the tap.
    expect(r.services.signInWithPasskey).toHaveBeenCalledWith({ passkey: 'pk' })
    for (let i = 0; i < 4; i++) await flush()
    expect({
      passkeys: r.services.createPasskey.mock.calls.length,
      opens: r.services.openAccount.mock.calls.length,
      grants: r.services.grantGift.mock.calls.length,
      bar: firstTip.get().phase,
    }).toEqual({ passkeys: 1, opens: 2, grants: 1, bar: 'ready' })
  })

  it('not recognized: a new passkey, with its own prompt, and the sheet says so', async () => {
    const r = await unknownAccount({
      signInWithPasskey: vi.fn(() =>
        Promise.reject(new NewcomerError('not-recognized'))
      ),
    })
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'start', note: 'lost' })
    expect(r.services.prepare).toHaveBeenCalledTimes(2)
    r.flow.create()
    expect(r.services.createPasskey).toHaveBeenCalledTimes(2)
  })

  it('a cancelled sign-in changes nothing and never registers again', async () => {
    const r = await unknownAccount({
      signInWithPasskey: vi.fn(() =>
        Promise.reject(new NewcomerError('cancelled'))
      ),
    })
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    expect(r.services.createPasskey).toHaveBeenCalledTimes(1)
    expect(r.services.prepare).toHaveBeenCalledTimes(1)
  })

  it('without a sign-in in the services, Try again then tries nothing: no second passkey', async () => {
    const r = await unknownAccount({})
    expect(r.flow.retrySignsIn()).toBe(false)
    for (let i = 0; i < 3; i++) {
      r.flow.retry()
      for (let j = 0; j < 4; j++) await flush()
    }
    expect({
      view: r.flow.get(),
      passkeys: r.services.createPasskey.mock.calls.length,
      opens: r.services.openAccount.mock.calls.length,
      prepares: r.services.prepare.mock.calls.length,
      bar: firstTip.get().phase,
    }).toEqual({
      view: { name: 'account-failed', reason: 'unknown' },
      passkeys: 1,
      opens: 2,
      prepares: 1,
      bar: 'refused',
    })
  })

  it('new accounts paused: said so, and no Try again', async () => {
    const r = rig({
      openAccount: vi.fn(() =>
        Promise.reject(new NewcomerError('accounts-paused'))
      ),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'account-failed', reason: 'paused' })
    r.flow.retry()
    expect(r.services.openAccount).toHaveBeenCalledTimes(1)
  })
})

describe('a signed-in reader whose practice money never started', () => {
  it('gets the same start with no passkey, and the press asks for the gift', async () => {
    const r = rig({ support: () => 'no' as const })
    r.flow.open(one, { signedIn: true })
    await flush()
    expect(r.flow.get()).toEqual({ name: 'start', note: null })
    expect(r.flow.signedInStart()).toBe(true)
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      passkeys: r.services.createPasskey.mock.calls.length,
      opens: r.services.openAccount.mock.calls.length,
      grants: r.services.grantGift.mock.calls.length,
      bar: firstTip.get().phase,
    }).toEqual({ passkeys: 0, opens: 0, grants: 1, bar: 'ready' })
  })
})

describe('the prepared challenge', () => {
  it('is asked for again before it ages past what the server keeps', async () => {
    const r = rig()
    r.flow.open(one)
    await flush()
    expect(r.services.prepare).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(PREPARED_MAX_MS)
    expect(r.services.prepare).toHaveBeenCalledTimes(2)
  })

  it('goes back when the sheet stays closed, and not on a remount', async () => {
    const dispose = vi.fn()
    const r = rig({ dispose })
    r.flow.open(one)
    await flush()
    r.flow.dismiss()
    r.flow.open(one)
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    expect(dispose).not.toHaveBeenCalled()
    r.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    expect(dispose).toHaveBeenCalledWith('challenge-1')
  })
})

describe('the tab lock lives at most LOCK_MAX_MS', () => {
  it('stops renewing at its cap while the clock runs, so another tab may take it after', async () => {
    const storage = memory()
    const a = tabLock(storage, 'tab-a')
    expect(a.take()).toBe(true)
    const b = tabLock(storage, 'tab-b')
    // Renewed while under the cap: the other tab is still refused.
    await vi.advanceTimersByTimeAsync(LOCK_MAX_MS - LOCK_RENEW_MS)
    expect(b.take()).toBe(false)
    // Past the cap the stamp is no longer renewed, and ages out.
    await vi.advanceTimersByTimeAsync(LOCK_STALE_MS + 2 * LOCK_RENEW_MS)
    expect(b.take()).toBe(true)
  })
})

describe('the prepared challenge at the press', () => {
  it('an answer older than PREPARED_MAX_MS (its refresh fired late) makes no prompt and is asked for again', async () => {
    const r = rig()
    r.flow.open(one)
    await flush()
    // The page slept: the clock moved, its timers did not run.
    vi.setSystemTime(Date.now() + PREPARED_MAX_MS + 1)
    r.flow.create()
    await flush()
    expect(r.services.createPasskey).not.toHaveBeenCalled()
    expect(r.services.prepare).toHaveBeenCalledTimes(2)
    expect(r.flow.get()).toEqual({ name: 'start', note: null })
  })
})

describe("sign-out forgets this browser's practice key", () => {
  it('the cleanups ask the services to forget it', async () => {
    const r = rig()
    installNewcomerServices(r.services as never)
    const { cleanups } = await import('@/shell/signOut/newcomer')
    for (const c of cleanups) await c.run({ unfinished: [] })
    expect(r.services.forgetGiftKey).toHaveBeenCalledTimes(1)
  })
})

describe('a browser that cannot hold a key script cannot read', () => {
  it('routes to a wallet before any passkey, signed in or not', async () => {
    for (const signedIn of [false, true]) {
      const r = rig({
        prepare: vi.fn(
          async (): Promise<Prepared> => ({
            create: 'challenge-1',
            mode: 'grant',
            gift,
            perTip: gift,
            keys: 'no',
          })
        ),
      })
      r.flow.open(one, { signedIn })
      await flush()
      expect(r.flow.get()).toEqual({ name: 'no-gift', why: 'key' })
      r.flow.create()
      await flush()
      expect({
        passkeys: r.services.createPasskey.mock.calls.length,
        grants: r.services.grantGift.mock.calls.length,
        bar: firstTip.get().phase,
      }).toEqual({ passkeys: 0, grants: 0, bar: 'idle' })
    }
  })
})
