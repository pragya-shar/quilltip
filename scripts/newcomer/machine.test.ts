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
  CHANGE_FLOOR_MS,
  PENDING_RETRY_MS,
  PENDING_SLOW_RETRY_MS,
  GIFT_ANSWER_MS,
  GRANT_ASK_LIMIT_MS,
  GRANT_LAST_ANSWER_MS,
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
import { HELD_PRESS_MS } from '@/components/newcomer/flowLimit'
import { LOCK_KEY, LOCK_STALE_MS, tabLock } from '@/components/newcomer/tabLock'
import { giftMark } from '@/components/newcomer/giftMark'
import { renewQuietly } from '@/components/newcomer/practiceHere'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import { words } from '@/components/newcomer/words'
import { FIRST_TIP_FOR_MS } from '@/lib/payments/firstTipRequest'
import { leftOfFirst, leftTips } from '@/lib/payments/leftTips'
import type { FirstTipRequest } from '@/lib/payments/types'
import { toastStore } from '@/system/toast'
import { tokenNames } from '../payments/sessionToken'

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
  opts: {
    tab?: string
    storage?: ReturnType<typeof memory>
    sessionUser?: () => string | null
    /** This tab's Web Lock manager (none: the stamp). */
    locks?: Parameters<typeof tabLock>[3]
    /** Whether a sign-out is under way in this browser (none: never). */
    signingOut?: () => boolean
    /** Whether the browser still counts the tap (none: it does). */
    activation?: () => boolean
    /** The sheet that shows. */
    shown?: () => unknown
  } = {}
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
    // XLM's price at the press, USD.
    notePress: async () => 0.12,
    createPasskey: vi.fn(
      async (): Promise<CreatedPasskey> => ({
        passkey: 'pk',
      })
    ),
    // The account the passkey step signed in, naming its user.
    openAccount: vi.fn(
      async (): Promise<OpenedAccount> => ({
        account: 'acct',
        user: 'acct',
      })
    ),
    deviceKey: vi.fn(async () => ({ publicKey: 'dev-1', extractable: false })),
    // Its request leaves, then the server grants.
    grantGift: vi.fn(
      async (input: { sent?: () => void }): Promise<GiftResult> => {
        input.sent?.()
        return { ok: true }
      }
    ),
    registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => ({ ok: true })),
    giftKey: vi.fn(async () => ({ held: false }) as const),
    account: () => 'acct',
    forgetGiftKey: vi.fn(async () => {}),
    ...over,
  } as unknown as Fakes
  // An account answer names the user it signed in (the live services always
  // do), unless the test says otherwise (`user` set, even to undefined).
  const withUser = <A extends unknown[]>(
    fn: ((...args: A) => Promise<OpenedAccount>) | undefined
  ) =>
    fn &&
    vi.fn(async (...args: A) => {
      const opened = await fn(...args)
      return 'user' in opened ? opened : { ...opened, user: 'acct' }
    })
  const real = {
    open: services.openAccount as unknown as () => Promise<OpenedAccount>,
    signIn: services.signInWithPasskey as unknown as
      | ((p: CreatedPasskey) => Promise<OpenedAccount>)
      | undefined,
  }
  services.openAccount = withUser(real.open) as never
  if (real.signIn) services.signInWithPasskey = withUser(real.signIn) as never
  const ui = { open: vi.fn(), close: vi.fn(), shown: opts.shown }
  const storage = opts.storage ?? memory()
  const flow = createFlow({
    services: services as unknown as NewcomerServices,
    ui,
    activation: opts.activation,
    lock: tabLock(
      storage,
      opts.tab ?? 'tab-a',
      Date.now,
      opts.locks ?? (() => null)
    ),
    // Signed in as the account's user, as the page reads its session (a
    // test names another reader, or none, itself).
    sessionUser: opts.sessionUser ?? (() => 'acct'),
    signingOut: opts.signingOut,
  })
  return { flow, services, ui, storage }
}

const flush = () => vi.advanceTimersByTimeAsync(0)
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

  it('a registration answered on a page that loads afresh as the new account: no key step, grant or tip, and no failure shown', async () => {
    const cp = manual<CreatedPasskey>()
    const r = rig({ createPasskey: cp.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    const moved = Object.assign(new Error('moved'), { name: 'AccountMoved' })
    cp.calls[0]!.reject(moved)
    await flush()
    await flush()
    expect({
      view: r.flow.get(),
      openAccount: r.services.openAccount.mock.calls.length,
      deviceKey: r.services.deviceKey.mock.calls.length,
      registerGiftKey: r.services.registerGiftKey.mock.calls.length,
      grantGift: r.services.grantGift.mock.calls.length,
      bar: firstTip.get().phase,
      barPhasesSeen: [...phases],
      stored: [...r.storage.items.keys()],
      mark: giftMark.had('acct'),
    }).toEqual({
      view: { name: 'prompting' },
      openAccount: 0,
      deviceKey: 0,
      registerGiftKey: 0,
      grantGift: 0,
      bar: 'idle',
      barPhasesSeen: [],
      stored: [],
      mark: false,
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

  it('the account answers after 30 s: the same attempt goes on: one account, one grant, one ready', async () => {
    const oa = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS + 15_000)
    const at45 = { view: r.flow.get(), bar: firstTip.get().phase }
    // Another press meanwhile: the attempt under way keeps its own line.
    r.flow.open(two)
    const elsewhere = r.flow.get()
    r.flow.dismiss()
    oa.calls[0]!.resolve({ account: 'acct' })
    for (let i = 0; i < 4; i++) await flush()
    const ready = firstTip.get()
    expect({
      at45,
      elsewhere,
      accounts: oa.fn.mock.calls.length,
      grants: r.services.grantGift.mock.calls.length,
      refusals: phases.filter((p) => p === 'refused').length,
      ready: ready.phase === 'ready' ? ready.passage?.text : ready.phase,
    }).toEqual({
      at45: { view: { name: 'away' }, bar: 'opening' },
      elsewhere: { name: 'still-opening' },
      accounts: 1,
      grants: 1,
      refusals: 0,
      ready: 'Line one.',
    })
  })

  it('the grant lands at 45 s: one account, one grant, one ready tip for the bar, and the reader was never told it was not sent', async () => {
    const gg = manual<GiftResult>()
    const r = rig({ grantGift: gg.fn })
    const views: string[] = []
    r.flow.subscribe(() => views.push(r.flow.get().name))
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await flush()
    expect(gg.fn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(45_000)
    const at45 = firstTip.get().phase
    gg.calls[0]!.resolve({ ok: true })
    for (let i = 0; i < 4; i++) await flush()
    const ready = firstTip.get()
    if (ready.phase !== 'ready') throw new Error(`not ready: ${ready.phase}`)
    // The bar's own send is not here (the hand-off's tests cover it): the
    // flow hands it exactly one tip to send.
    expect({
      at45,
      accounts: r.services.openAccount.mock.calls.length,
      grants: gg.fn.mock.calls.length,
      passkeys: r.services.createPasskey.mock.calls.length,
      readyTips: phases.filter((p) => p === 'ready').length,
      refusals: phases.filter((p) => p === 'refused').length,
      reopened: r.ui.open.mock.calls.length,
      saidNotSent: views.some((v) => v === 'refused' || v === 'account-failed'),
    }).toEqual({
      at45: 'opening',
      accounts: 1,
      grants: 1,
      passkeys: 1,
      readyTips: 1,
      refusals: 0,
      reopened: 0,
      saidNotSent: false,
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
        .mockResolvedValueOnce({ ok: false, reason: 'network' })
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

describe("the press's price goes with the ready tip", () => {
  const ready = () => {
    const state = firstTip.get()
    return state.phase === 'ready' ? state.priceUsd : state.phase
  }

  it("the ready tip carries XLM's price at the press", async () => {
    const r = rig({ notePress: vi.fn(async () => 0.2) })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(ready()).toBe(0.2)
  })

  it('pressed while the sheet still loads: the tip carries the time and the price of that press', async () => {
    const offer = manual<Prepared>()
    // At the press, then as the prompt opens.
    const prices = [0.2]
    const r = rig({
      prepare: offer.fn,
      notePress: vi.fn(async () => (prices.length ? prices.shift()! : 0.3)),
    })
    r.flow.open(one)
    await flush()
    const pressed = Date.now()
    r.flow.create()
    await vi.advanceTimersByTimeAsync(3_000)
    offer.calls[0]!.resolve({
      create: 'challenge-1',
      mode: 'grant',
      gift,
      perTip: gift,
    })
    for (let i = 0; i < 6; i++) await flush()
    const tip = firstTip.get()
    expect({
      phase: tip.phase,
      ...(tip.phase === 'ready'
        ? { price: tip.priceUsd, waited: (tip.pressedAt ?? 0) - pressed }
        : {}),
    }).toEqual({ phase: 'ready', price: 0.2, waited: 0 })
  })

  it('no price could be read at the press: never handed, not sent and not charged', async () => {
    const r = rig({ notePress: vi.fn(async () => null) })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(firstTip.get()).toMatchObject({
      phase: 'refused',
      notSent: true,
      unconfirmed: true,
    })
  })

  it('Try again is a press of its own: its run is judged at its own price', async () => {
    const notePress = vi
      .fn()
      .mockResolvedValueOnce(0.1)
      .mockResolvedValueOnce(0.3)
    const r = rig({
      notePress,
      openAccount: vi
        .fn()
        .mockRejectedValueOnce(new NewcomerError('network'))
        .mockResolvedValueOnce({ account: 'acct' }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect({ presses: notePress.mock.calls.length, price: ready() }).toEqual({
      presses: 2,
      price: 0.3,
    })
  })

  it('after a reload, "Sign in and tip" notes its own press', async () => {
    // A passkey made before the reload whose answer was lost: the new page
    // opens on its account, and the reader's press signs in with it.
    const notePress = vi.fn(async () => 0.25)
    const r = rig({
      notePress,
      prepare: vi.fn(
        async (): Promise<Prepared> => ({
          create: 'challenge-1',
          mode: 'grant',
          gift,
          perTip: gift,
          lost: { passkey: { lost: 'cred-1' } },
        })
      ),
      signInWithPasskey: vi.fn(async () => ({ account: 'acct' })),
    })
    r.flow.open(one)
    for (let i = 0; i < 2; i++) await flush()
    expect(r.flow.retrySignsIn()).toBe(true)
    expect(notePress).not.toHaveBeenCalled()
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect({ presses: notePress.mock.calls.length, price: ready() }).toEqual({
      presses: 1,
      price: 0.25,
    })
  })
})

describe('a page loaded again after a passkey whose answer was lost', () => {
  it('has the challenge of its sign-in asked for as the sheet opens, before any tap', async () => {
    const readySignIn = vi.fn()
    const signInWithPasskey = vi.fn(async () => ({ account: 'acct' }))
    const r = rig({
      prepare: vi.fn(
        async (): Promise<Prepared> => ({
          create: 'challenge-1',
          mode: 'grant',
          gift,
          perTip: gift,
          lost: { passkey: { lost: 'cred-1' } },
        })
      ),
      readySignIn,
      signInWithPasskey,
    })
    r.flow.open(one)
    for (let i = 0; i < 2; i++) await flush()
    expect(r.flow.retrySignsIn()).toBe(true)
    expect(readySignIn.mock.calls).toEqual([['cred-1']])
    expect(signInWithPasskey).not.toHaveBeenCalled()
  })
})

describe('"sign in again" of a passkey made on this page', () => {
  /** The grant's answers in turn; the last one stays. */
  const answers = (...all: GiftResult[]) => {
    let n = 0
    return vi.fn(
      async (): Promise<GiftResult> => all[Math.min(n++, all.length - 1)]!
    )
  }
  const wantsSignIn: GiftResult = { ok: false, reason: 'sign-in-again' }

  it('has its challenge asked for as the sheet says so, before any tap: the first tap signs in and tips', async () => {
    const readySignIn = vi.fn()
    // As live: a tap opens the prompt only with the challenge here.
    const signInWithPasskey = vi.fn(async () => {
      if (!readySignIn.mock.calls.length) throw new NewcomerError('not-ready')
      return { account: 'acct' }
    })
    const r = rig({
      grantGift: answers(wantsSignIn, { ok: true }),
      readySignIn,
      signInWithPasskey,
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 6; i++) await flush()
    const told = r.flow.get()
    const readied = readySignIn.mock.calls.map((c) => c[0])
    r.flow.retry()
    for (let i = 0; i < 6; i++) await flush()
    expect({ told, readied, tip: firstTip.get().phase }).toEqual({
      told: { name: 'refused', reason: 'sign-in-again' },
      readied: ['acct'],
      tip: 'ready',
    })
  })

  it('the same for a run that ends signed out in another tab, and for its reader who comes back', async () => {
    let who: string | null = 'acct'
    const readySignIn = vi.fn()
    const r = rig(
      {
        grantGift: answers({ ok: 'pending' }),
        readySignIn,
        signInWithPasskey: vi.fn(async () => ({ account: 'acct' })),
      },
      { sessionUser: () => who }
    )
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    who = null
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
    const signedOut = {
      view: r.flow.get(),
      readied: readySignIn.mock.calls.map((c) => c[0]),
    }
    who = 'acct'
    readySignIn.mockClear()
    r.flow.open(one)
    await flush()
    expect({
      signedOut,
      back: r.flow.get(),
      readied: readySignIn.mock.calls.map((c) => c[0]),
    }).toEqual({
      signedOut: {
        view: { name: 'refused', reason: 'sign-in-again', why: 'signed-out' },
        readied: ['acct'],
      },
      back: { name: 'refused', reason: 'sign-in-again', why: 'back' },
      readied: ['acct'],
    })
  })

  it('a passkey that was never named asks for none', async () => {
    const readySignIn = vi.fn()
    const r = rig({
      openAccount: vi.fn(async () => ({ account: 'passkey', user: 'acct' })),
      grantGift: answers(wantsSignIn),
      readySignIn,
      signInWithPasskey: vi.fn(async () => ({ account: 'acct' })),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 6; i++) await flush()
    expect({
      view: r.flow.get(),
      readied: readySignIn.mock.calls.length,
    }).toEqual({
      view: { name: 'refused', reason: 'sign-in-again' },
      readied: 0,
    })
  })

  describe('tapped before its challenge is here', () => {
    /** On the sheet, with the challenge of the next prompt on its way. */
    async function early(
      opts: Parameters<typeof rig>[1] = {},
      over: Parameters<typeof rig>[0] = {}
    ) {
      let come!: () => void
      let fail!: (error: Error) => void
      const ready = new Promise<void>((ok, no) => {
        come = ok
        fail = no
      })
      let here = false
      let closes = false
      const signInWithPasskey = vi.fn(async () => {
        if (closes) throw new NewcomerError('cancelled')
        if (!here) throw new NewcomerError('not-ready', undefined, { ready })
        return { account: 'acct' }
      })
      const r = rig(
        {
          grantGift: answers(wantsSignIn, { ok: true }),
          signInWithPasskey,
          ...over,
        },
        opts
      )
      r.flow.open(one)
      await flush()
      r.flow.create()
      for (let i = 0; i < 6; i++) await flush()
      const tapped = Date.now()
      const steady = performance.now()
      r.flow.retry()
      await flush()
      return {
        ...r,
        tapped,
        steady,
        /** The next prompt opens, and the reader closes it. */
        closes: () => (closes = true),
        fail: () => fail(new Error('no answer')),
        come: async () => {
          here = true
          come()
          for (let i = 0; i < 6; i++) await flush()
        },
        prompts: () => signInWithPasskey.mock.calls.length,
      }
    }
    const asked = { name: 'refused', reason: 'sign-in-again' }

    it('the same tap opens the prompt as it comes, once', async () => {
      const r = await early()
      const waits = r.flow.get()
      const before = r.prompts()
      await vi.advanceTimersByTimeAsync(3_000)
      await r.come()
      const state = firstTip.get()
      expect({
        waits,
        prompts: r.prompts() - before,
        tip: state.phase,
        // Its age counts from the tap, not from the prompt.
        waited:
          state.phase === 'ready'
            ? [(state.pressedAt ?? 0) - r.tapped, state.steady! - r.steady]
            : null,
        gifts: vi.mocked(r.services.grantGift).mock.calls.length,
      }).toEqual({
        waits: asked,
        prompts: 1,
        tip: 'ready',
        waited: [0, 0],
        gifts: 2,
      })
    })

    it.each([
      ['the price of the tap, also where it changes in the wait', 0.2, 0.2],
      ['a price read once more, where the tap found none', null, 0.3],
    ])('its tip carries %s', async (_, atTap, carried) => {
      // The first press, then the tap, then all that comes after it.
      const prices = [0.1, atTap]
      const r = await early(
        {},
        {
          notePress: vi.fn(async () => (prices.length ? prices.shift()! : 0.3)),
        }
      )
      await vi.advanceTimersByTimeAsync(3_000)
      await r.come()
      expect(firstTip.get()).toMatchObject({
        phase: 'ready',
        priceUsd: carried,
      })
    })

    it('tapped twice before it comes: one prompt', async () => {
      const r = await early()
      await vi.advanceTimersByTimeAsync(400)
      r.flow.retry()
      await flush()
      const before = r.prompts()
      await r.come()
      expect({
        prompts: r.prompts() - before,
        tip: firstTip.get().phase,
      }).toEqual({ prompts: 1, tip: 'ready' })
    })

    it.each([
      [
        'it came too late',
        {},
        () => vi.advanceTimersByTimeAsync(HELD_PRESS_MS + 1),
      ],
      ['the browser counts the tap no more', { activation: () => false }, null],
      [
        'the sheet was closed',
        {},
        async (r: Awaited<ReturnType<typeof early>>) => r.flow.dismiss(),
      ],
      [
        'the sheet was closed and opened again',
        {},
        async (r: Awaited<ReturnType<typeof early>>) => {
          r.flow.dismiss()
          r.flow.open(one)
        },
      ],
    ] as const)(
      '%s: no prompt by itself, and the next tap opens it',
      async (_, opts, first) => {
        const r = await early(opts)
        await first?.(r)
        await r.come()
        const alone = { prompts: r.prompts(), view: r.flow.get() }
        r.flow.retry()
        for (let i = 0; i < 6; i++) await flush()
        expect({ alone, prompts: r.prompts() }).toEqual({
          alone: { prompts: 1, view: asked },
          prompts: 2,
        })
      }
    )

    it('another account signed in elsewhere, or a sign-out: no prompt by itself for the one who tapped', async () => {
      const after = async (then: string | null) => {
        let who: string | null = 'acct'
        const r = await early({ sessionUser: () => who })
        who = then
        await r.come()
        return { prompts: r.prompts(), view: r.flow.get() }
      }
      const alone = { prompts: 1, view: asked }
      expect([await after('someone-else'), await after(null)]).toEqual([
        alone,
        alone,
      ])
    })

    it('tapped again meanwhile, and that prompt was closed: no other opens by itself', async () => {
      const r = await early()
      r.closes()
      r.flow.retry()
      for (let i = 0; i < 6; i++) await flush()
      const closed = r.prompts()
      await r.come()
      expect({ closed, prompts: r.prompts(), view: r.flow.get() }).toEqual({
        closed: 2,
        prompts: 2,
        view: asked,
      })
    })

    it('another sheet shows by then: no prompt over it', async () => {
      let sheet: unknown = 'first tip'
      const r = await early({ shown: () => sheet })
      sheet = 'how it works'
      await r.come()
      expect({ prompts: r.prompts(), view: r.flow.get() }).toEqual({
        prompts: 1,
        view: asked,
      })
    })

    it('the challenge is gone again as it is used: one tap asks for no third prompt', async () => {
      const comes: (() => void)[] = []
      const signInWithPasskey = vi.fn(async () => {
        const ready = new Promise<void>((ok) => comes.push(ok))
        throw new NewcomerError('not-ready', undefined, { ready })
      })
      const r = rig({ grantGift: answers(wantsSignIn), signInWithPasskey })
      r.flow.open(one)
      await flush()
      r.flow.create()
      for (let i = 0; i < 6; i++) await flush()
      r.flow.retry()
      for (let i = 0; i < 4; i++) {
        for (let k = 0; k < 6; k++) await flush()
        comes[i]?.()
      }
      expect({
        prompts: signInWithPasskey.mock.calls.length,
        view: r.flow.get(),
      }).toEqual({ prompts: 2, view: asked })
    })

    it('no challenge comes: the sheet stays as it was, and nothing is asked', async () => {
      const r = await early()
      r.fail()
      for (let i = 0; i < 6; i++) await flush()
      expect({
        prompts: r.prompts(),
        view: r.flow.get(),
        gifts: vi.mocked(r.services.grantGift).mock.calls.length,
      }).toEqual({ prompts: 1, view: asked, gifts: 1 })
    })
  })
})

describe('the waits and their races', () => {
  it('the bar ends the opening tip (tipping went off there): the run writes no more of it, the slow words and ready included', async () => {
    const oa = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    const id = (firstTip.get() as { id: string }).id
    firstTip.endedOff(id)
    const ended = firstTip.get()
    await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS)
    const at8 = firstTip.get()
    oa.calls[0]!.resolve({ account: 'acct' })
    for (let i = 0; i < 4; i++) await flush()
    expect({
      ended: ended.phase,
      at8: at8.phase,
      after: firstTip.get(),
    }).toMatchObject({
      ended: 'refused',
      at8: 'refused',
      after: { phase: 'refused', id, notSent: true, unconfirmed: true },
    })
  })

  it('an ended tip stays ended when the store goes idle (a reader change): the grant landing later writes nothing', async () => {
    const oa = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    const id = (firstTip.get() as { id: string }).id
    firstTip.endedOff(id)
    // Signed out in another tab: the store lets the end go.
    firstTipWriter.set({ phase: 'idle' })
    oa.calls[0]!.resolve({ account: 'acct', user: 'user-new' })
    for (let i = 0; i < 6; i++) await flush()
    await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS)
    expect(firstTip.get()).toEqual({ phase: 'idle' })
  })

  it('slow words at 8 s; past 30 s and for minutes after, still waiting, never refused', async () => {
    const oa = manual<OpenedAccount>()
    const r = rig({ openAccount: oa.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS)
    const at8 = firstTip.get()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const later = firstTip.get()
    expect({
      at8: at8.phase === 'opening' ? at8.detail : at8.phase,
      later: later.phase === 'opening' ? later.detail : later.phase,
      opens: r.ui.open.mock.calls.length,
      lockHeld: r.storage.items.size > 0,
    }).toEqual({
      at8: words.openingSlow,
      later: words.openingSlow,
      opens: 0,
      lockHeld: true,
    })
  })

  it('a grant answer held open (the connection up, no reply): the wait ends at the limit, not sent, with Try again', async () => {
    const grantGift = vi.fn(() => new Promise<GiftResult>(() => {}))
    const r = rig({ grantGift })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(GRANT_ASK_LIMIT_MS + 30_000)
    const ended = { view: r.flow.get(), bar: firstTip.get().phase }
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      ended,
      asks: grantGift.mock.calls.length,
      keys: grantGift.mock.calls.map(
        (c) =>
          ((c as unknown[])[0] as { devicePublicKey: string }).devicePublicKey
      ),
    }).toEqual({
      ended: {
        view: { name: 'refused', reason: 'unanswered' },
        bar: 'refused',
      },
      asks: 2,
      keys: ['dev-1', 'dev-1'],
    })
  })

  it('a run that ended by its limit ends its asks and its key step too: their signal is aborted, so nothing they still wait on is sent', async () => {
    const signals: AbortSignal[] = []
    const r = rig({
      deviceKey: vi.fn(async (input?: { signal?: AbortSignal }) => {
        if (input?.signal) signals.push(input.signal)
        return { publicKey: 'dev-1', extractable: false }
      }),
      grantGift: vi.fn((input: { signal?: AbortSignal }) => {
        if (input.signal) signals.push(input.signal)
        return new Promise<GiftResult>(() => {})
      }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    const during = signals.map((x) => x.aborted)
    await vi.advanceTimersByTimeAsync(GRANT_ASK_LIMIT_MS + 30_000)
    expect({
      view: r.flow.get(),
      during,
      after: signals.map((x) => x.aborted),
    }).toEqual({
      view: { name: 'refused', reason: 'unanswered' },
      during: [false, false],
      after: [true, true],
    })
  })

  it("another reader signs in (another tab) between two asks of one run: the run ends as another account's, and no ask goes under their session", async () => {
    let who = 'acct'
    const grantGift = vi.fn(
      async (): Promise<GiftResult> => ({ ok: 'pending' })
    )
    const r = rig(
      {
        grantGift,
        openAccount: vi.fn(async () => ({ account: 'acct', user: 'acct' })),
      },
      { sessionUser: () => who }
    )
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    const asksBefore = grantGift.mock.calls.length
    who = 'someone-else'
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
    expect({
      asksBefore,
      asks: grantGift.mock.calls.length,
      view: r.flow.get(),
    }).toEqual({
      asksBefore: 1,
      asks: 1,
      view: { name: 'refused', reason: 'reader-changed' },
    })
  })

  it.each([
    ['another tab stored its own sign-in, unheard by this page', 'here', 'b'],
    ['the page itself belongs to another reader by now', 'b', 'here'],
  ])(
    'a sheet opened signed in, and %s: the press asks nothing for either',
    async (_what, page, stored) => {
      let who = 'here'
      let bound = 'here'
      const grantGift = vi.fn(async (): Promise<GiftResult> => ({ ok: true }))
      const r = rig(
        { grantGift, pageReader: () => bound },
        { sessionUser: () => who }
      )
      r.flow.open(one, { signedIn: true })
      await flush()
      who = stored
      bound = page
      r.flow.create()
      for (let i = 0; i < 4; i++) await flush()
      expect({
        asks: grantGift.mock.calls.length,
        keySteps: r.services.deviceKey.mock.calls.length,
        view: r.flow.get(),
      }).toEqual({
        asks: 0,
        keySteps: 0,
        view: { name: 'refused', reason: 'reader-changed' },
      })
    }
  )

  it('a sheet opened signed in after another tab stored its own sign-in: refused, and only the keys of the reader of this page go', async () => {
    const grantGift = vi.fn(async (): Promise<GiftResult> => ({ ok: true }))
    const r = rig(
      { grantGift, pageReader: () => 'here' },
      { sessionUser: () => 'b' }
    )
    r.flow.open(one, { signedIn: true })
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      asks: grantGift.mock.calls.length,
      forgotten: r.services.forgetGiftKey.mock.calls,
      view: r.flow.get(),
    }).toEqual({
      asks: 0,
      forgotten: [[{ reader: 'here' }]],
      view: { name: 'refused', reason: 'reader-changed' },
    })
  })

  it('a sheet opened signed in before the page knew its account: the press is for that account or for nobody', async () => {
    let who: string | null = null
    let bound: string | null = null
    const grantGift = vi.fn(async (): Promise<GiftResult> => ({ ok: true }))
    const r = rig(
      { grantGift, pageReader: () => bound },
      { sessionUser: () => who }
    )
    r.flow.open(one, { signedIn: true })
    await flush()
    bound = 'here'
    who = 'b'
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect({ asks: grantGift.mock.calls.length, view: r.flow.get() }).toEqual({
      asks: 0,
      view: { name: 'refused', reason: 'reader-changed' },
    })
  })

  it('a sheet opened signed in, the same reader at the press: the ask is theirs', async () => {
    const grantGift = vi.fn(
      async (_ask: { reader?: string | null }): Promise<GiftResult> => ({
        ok: true,
      })
    )
    const r = rig(
      { grantGift, pageReader: () => 'here' },
      { sessionUser: () => 'here' }
    )
    r.flow.open(one, { signedIn: true })
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(grantGift.mock.calls.map(([ask]) => ask.reader)).toEqual(['here'])
  })

  it("the server refuses the ask as another account's: the run ends as a changed reader, and is not asked again", async () => {
    const grantGift = vi.fn(
      async (): Promise<GiftResult> => ({ ok: false, reason: 'reader-changed' })
    )
    const r = rig({ grantGift })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS * 5)
    expect({
      asks: grantGift.mock.calls.length,
      view: r.flow.get(),
    }).toEqual({
      asks: 1,
      view: { name: 'refused', reason: 'reader-changed' },
    })
  })

  it.each([
    [
      'another reader is signed in here once the account is open',
      { sessionUser: () => 'someone-else' },
      {},
      { reason: 'reader-changed' },
    ],
    [
      "the server refuses the ask as another account's",
      {},
      {
        grantGift: vi.fn(
          async (): Promise<GiftResult> => ({
            ok: false,
            reason: 'reader-changed',
          })
        ),
      },
      { reason: 'reader-changed' },
    ],
    [
      'the passkey answer names nobody',
      {},
      {
        openAccount: vi.fn(async () => ({ account: 'acct', user: undefined })),
      },
      { reason: 'sign-in-again', why: 'no-reader' },
    ],
    [
      'nobody is signed in here once the account is open',
      { sessionUser: () => null },
      {},
      { reason: 'sign-in-again', why: 'signed-out' },
    ],
  ])(
    'the sheet has closed for the wait, and %s: it opens again, once, and says so',
    async (_what, page, services, said) => {
      const locks = browserLocks()
      const r = rig(services as never, { ...page, locks })
      // The sheet's body opens the flow, for this tip, as it mounts.
      r.ui.open.mockImplementation((tip) => r.flow.open(tip))
      r.flow.open(one)
      await flush()
      r.flow.create()
      for (let i = 0; i < 4; i++) await flush()
      expect({
        opened: r.ui.open.mock.calls,
        view: r.flow.get(),
      }).toEqual({ opened: [[one]], view: { name: 'refused', ...said } })
      // Its sheet has no press, so another tab can tip meanwhile.
      if (said.reason === 'reader-changed') {
        const other = rig({}, { tab: 'tab-b', locks })
        other.flow.open(one)
        await flush()
        other.flow.create()
        for (let i = 0; i < 4; i++) await flush()
        expect(other.services.createPasskey).toHaveBeenCalledTimes(1)
      }
      // Read and closed: the next press here is a new one, from the start.
      r.flow.dismiss()
      if (said.reason === 'reader-changed') {
        r.flow.open(one)
        await flush()
        expect(r.flow.get()).toEqual({ name: 'start', note: null })
      }
    }
  )

  it('another reader signs in before Try again: Try again asks nothing under their session', async () => {
    let who = 'acct'
    const grantGift = vi.fn(
      async (): Promise<GiftResult> => ({ ok: false, reason: 'network' })
    )
    const r = rig(
      {
        grantGift,
        openAccount: vi.fn(async () => ({ account: 'acct', user: 'acct' })),
      },
      { sessionUser: () => who }
    )
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    const ended = r.flow.get()
    who = 'someone-else'
    r.flow.retry()
    // At once, in the tap: never a run under their session, not even its
    // sending view.
    const atTap = r.flow.get()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      ended,
      atTap,
      asks: grantGift.mock.calls.length,
      keySteps: r.services.deviceKey.mock.calls.length,
      view: r.flow.get(),
    }).toEqual({
      ended: { name: 'refused', reason: 'network' },
      atTap: { name: 'refused', reason: 'reader-changed' },
      asks: 1,
      keySteps: 1,
      view: { name: 'refused', reason: 'reader-changed' },
    })
  })

  it("a key step dropped by the services (its run or reader gone) reads as no answer, never as this browser's failure", async () => {
    const r = rig({
      deviceKey: vi.fn(async () => {
        throw new NewcomerError('network')
      }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'refused', reason: 'network' })
  })

  it('a key step with no answer (its reads held open): the run ends at the limit, not sent, with Try again, and no grant is asked', async () => {
    const grantGift = vi.fn(async (): Promise<GiftResult> => ({ ok: true }))
    const r = rig({
      grantGift,
      deviceKey: vi.fn(() => new Promise<never>(() => {})),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(GRANT_ASK_LIMIT_MS - 1_000)
    const before = r.flow.get().name
    await vi.advanceTimersByTimeAsync(2_000)
    expect({
      before,
      ended: r.flow.get(),
      bar: firstTip.get().phase,
      asks: grantGift.mock.calls.length,
    }).toEqual({
      before: 'away',
      ended: { name: 'refused', reason: 'unanswered' },
      bar: 'refused',
      asks: 0,
    })
  })

  it("the account signed in here is noted for its tip before its grant is asked, with the run's own reader and passkey, so a reload speaks only to that reader", async () => {
    const order: unknown[] = []
    const opened = vi
      .spyOn(firstTipWriter, 'accountOpened')
      .mockImplementation((...args: unknown[]) => void order.push(args))
    const asked = vi
      .spyOn(firstTipWriter, 'grantAsked')
      .mockImplementation(() => {
        order.push('grant')
        return () => {}
      })
    try {
      const r = rig(
        {
          openAccount: vi.fn(
            async (): Promise<OpenedAccount> => ({
              account: 'cred-1',
              user: 'reader-1',
            })
          ),
        },
        // Signed in as the account's user.
        { sessionUser: () => 'reader-1' }
      )
      r.flow.open(one)
      await flush()
      r.flow.create()
      await flush()
      const state = firstTip.get()
      expect(order.slice(0, 2)).toEqual([
        // The last: only a press that saves its tip leaves the account to be
        // opened later.
        ['id' in state ? state.id : '', 'reader-1', 'cred-1', undefined],
        'grant',
      ])
    } finally {
      opened.mockRestore()
      asked.mockRestore()
    }
  })

  it("the grant's send is noted for its tip as its request leaves, so a reload knows practice money may land", async () => {
    const order: string[] = []
    const noted = vi
      .spyOn(firstTipWriter, 'grantAsked')
      .mockImplementation((id: string) => {
        order.push(`noted ${id}`)
        return () => {}
      })
    const r = rig({
      grantGift: vi.fn(
        async (input: { sent?: () => void }): Promise<GiftResult> => {
          const state = firstTip.get()
          order.push('setting up')
          input.sent?.()
          order.push(`answered ${'id' in state ? state.id : ''}`)
          return { ok: true }
        }
      ),
    })
    try {
      r.flow.open(one)
      await flush()
      r.flow.create()
      await flush()
      const id = order[1]?.replace('noted ', '') ?? ''
      expect({ order, named: id.startsWith('first-tip-') }).toEqual({
        order: ['setting up', `noted ${id}`, `answered ${id}`],
        named: true,
      })
    } finally {
      noted.mockRestore()
    }
  })

  it('an ask that returns without sending (its key setup waits, another tab holds it) notes nothing: no reload or second tab says "on its way" for it', async () => {
    const noted = vi.spyOn(firstTipWriter, 'grantAsked')
    let asks = 0
    const r = rig({
      grantGift: vi.fn(async (input: { sent?: () => void }) => {
        asks += 1
        // The first asks wait for a key setup: nothing leaves.
        if (asks < 3) return { ok: 'pending' } as const
        input.sent?.()
        return { ok: true } as const
      }),
    })
    try {
      r.flow.open(one)
      await flush()
      r.flow.create()
      await flush()
      const beforeSend = noted.mock.calls.length
      await vi.advanceTimersByTimeAsync(2 * PENDING_RETRY_MS + 100)
      expect({ beforeSend, afterSend: noted.mock.calls.length }).toEqual({
        beforeSend: 0,
        afterSend: 1,
      })
    } finally {
      noted.mockRestore()
    }
  })

  it("a page told that an earlier page's tip was not sent: its own press still reaches the bar (its id is its own)", async () => {
    const earlier = rig()
    earlier.flow.open(one)
    await flush()
    earlier.flow.create()
    await flush()
    const state = firstTip.get()
    const earlierId = 'id' in state ? state.id : ''
    earlier.flow.stop()
    // The reloaded page says the earlier page's tip was not sent.
    firstTipWriter.set({
      phase: 'refused',
      id: earlierId,
      articleId: one.articleId,
      notSent: true,
      unconfirmed: true,
    })
    const page = rig()
    page.flow.open(one)
    await flush()
    page.flow.create()
    await flush()
    const now = firstTip.get()
    expect({
      phase: now.phase,
      another: 'id' in now && now.id !== earlierId,
    }).toEqual({ phase: 'ready', another: true })
  })

  it('a grant that stays pending: asked every 3 s, then every 10 s past 30 s, and never refused', async () => {
    const r = rig({
      grantGift: vi.fn(async () => ({ ok: 'pending' }) as const),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(FLOW_LIMIT_MS)
    const asksAt30 = r.services.grantGift.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    const asksIn60 = r.services.grantGift.mock.calls.length - asksAt30
    expect({
      asksAt30Max: asksAt30 <= FLOW_LIMIT_MS / PENDING_RETRY_MS + 1,
      asksIn60Max: asksIn60 <= 60_000 / PENDING_SLOW_RETRY_MS + 1,
      asksIn60Min: asksIn60 >= 60_000 / PENDING_SLOW_RETRY_MS - 1,
      bar: firstTip.get().phase,
      view: r.flow.get(),
    }).toEqual({
      asksAt30Max: true,
      asksIn60Max: true,
      asksIn60Min: true,
      bar: 'opening',
      view: { name: 'away' },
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
      // Twice while it opens: the second names the gift ask's request.
      phases: ['opening', 'opening', 'ready', 'handed', 'idle'],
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
      pressedAt: Date.now(),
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
      pressedAt: Date.now(),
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
      grantGift: vi.fn(async () => ({
        ok: false as const,
        reason: 'network' as const,
      })),
    })
    installNewcomerServices(r.services as never)
    resetPageFlow()
    // The page's reader, as its session names them.
    const { paymentsStore } = await import('@/lib/payments/store')
    const read = vi
      .spyOn(paymentsStore, 'readSession')
      .mockImplementation(() => {})
    paymentsStore.setSession('acct|s1')
    const flow = pageFlow(r.services as never)
    flow.open(one)
    await flush()
    flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(flow.get()).toEqual({ name: 'refused', reason: 'network' })
    paymentsStore.setSession(null)
    read.mockRestore()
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
      {
        grantGift: vi.fn(async () => ({
          ok: false as const,
          reason: 'network' as const,
        })),
      },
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

  it('waits for the next press when the sheet closes, and goes back when it ages', async () => {
    const dispose = vi.fn()
    const r = rig({ dispose })
    r.flow.open(one)
    await flush()
    r.flow.dismiss()
    r.flow.open(one)
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    r.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    r.flow.open(one)
    await flush()
    expect(r.services.prepare).toHaveBeenCalledTimes(1)
    expect(dispose).not.toHaveBeenCalled()
    r.flow.dismiss()
    await vi.advanceTimersByTimeAsync(PREPARED_MAX_MS)
    expect(dispose).toHaveBeenCalledExactlyOnceWith('challenge-1')
    expect(r.services.prepare).toHaveBeenCalledTimes(1)
  })
})

describe('the tab lock', () => {
  it('is renewed for as long as its tab holds it: a slow account keeps it', async () => {
    const storage = memory()
    const a = tabLock(storage, 'tab-a', Date.now, () => null)
    expect(a.take()).toBe(true)
    const b = tabLock(storage, 'tab-b', Date.now, () => null)
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(b.take()).toBe(false)
    a.release()
    expect(b.take()).toBe(true)
  })

  it('of two tabs that write in the same moment, only one goes on', () => {
    const storage = memory()
    const a = tabLock(storage, 'tab-a', Date.now, () => null)
    // Tab b's write lands between a's write and a's read-back.
    const write = storage.setItem
    storage.setItem = (k: string, v: string) => {
      write(k, v)
      storage.setItem = write
      write(k, JSON.stringify({ tab: 'tab-b', at: Date.now() }))
    }
    expect(a.take()).toBe(false)
  })

  it('with Web Locks: asking for it ends once it is known whose it is', async () => {
    let grant = () => {}
    const a = tabLock(null, 'tab-a', Date.now, () => ({
      request: (_name, _options, cb) =>
        new Promise((done) => (grant = () => done(cb({})))),
    }))
    const known = vi.fn()
    const asked = Promise.resolve(a.prime()).then(known)
    await flush()
    expect(known).not.toHaveBeenCalled()
    expect(a.take()).toBe(false)
    grant()
    await asked
    expect(a.take()).toBe(true)
    // Held already: known at once.
    await a.prime()
  })

  it('with Web Locks: the tab whose sheet opened first holds it; the press only reads it', async () => {
    const held = new Map<string, string>()
    const manager = (tab: string) => ({
      request: vi.fn(
        async (name: string, _o: unknown, cb: (l: unknown) => unknown) => {
          if (held.has(name)) return cb(null)
          held.set(name, tab)
          return cb({ name })
        }
      ),
    })
    const a = tabLock(null, 'tab-a', Date.now, () => manager('a'))
    const b = tabLock(null, 'tab-b', Date.now, () => manager('b'))
    a.prime()
    await flush()
    b.prime()
    await flush()
    // Both press at once: only the tab that holds it goes on.
    expect({ a: a.take(), b: b.take() }).toEqual({ a: true, b: false })
    // A refusal gives nothing back: Try again in tab a still holds it.
    a.release()
    expect({ a: a.take(), b: b.take() }).toEqual({ a: true, b: false })
  })
})

describe('the Web Lock let go while it is asked for', () => {
  it('let go before its request was answered: the lock it is then given goes back at once', async () => {
    const locks = browserLocks({ grantLater: true })
    const a = tabLock(null, 'tab-a', Date.now, locks)
    const b = tabLock(null, 'tab-b', Date.now, locks)
    void a.prime()
    a.drop()
    await flush()
    await b.prime()
    expect({ b: b.take(), a: a.take() }).toEqual({ b: true, a: false })
  })

  it('let go, then asked for again before the answer: it is held', async () => {
    const locks = browserLocks({ grantLater: true })
    const a = tabLock(null, 'tab-a', Date.now, locks)
    void a.prime()
    a.drop()
    void a.prime()
    await flush()
    expect(a.take()).toBe(true)
  })

  it('a wait let go whose grant comes anyway (it was on its way): given back at once', async () => {
    const grants: ((lock: unknown) => unknown)[] = []
    const a = tabLock(null, 'tab-a', Date.now, () => ({
      request: (
        _name: string,
        options: { ifAvailable?: boolean },
        callback: (lock: unknown) => unknown
      ) =>
        // Another tab holds it: asked if free, no; then a wait.
        options.ifAvailable
          ? Promise.resolve(callback(null))
          : new Promise((done) => grants.push((lock) => done(callback(lock)))),
    }))
    await a.prime()
    a.drop()
    const kept = grants[0]!({ name: 'lock' })
    expect({ kept, held: a.take() }).toEqual({ kept: undefined, held: false })
  })
})

describe('a flow let go while its passkey is made', () => {
  it('the passkey answered after a sign-out let the flow go: no account opens, and nothing is sent', async () => {
    const made = manual<CreatedPasskey>()
    const r = rig({ createPasskey: made.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    r.flow.stop()
    made.calls[0]!.resolve({ passkey: 'pk' })
    for (let i = 0; i < 4; i++) await flush()
    expect({
      accounts: r.services.openAccount.mock.calls.length,
      grants: r.services.grantGift.mock.calls.length,
      phase: firstTip.get().phase,
    }).toEqual({ accounts: 0, grants: 0, phase: 'idle' })
  })

  it('also when the flow opened again for another tip before the answer', async () => {
    const made = manual<CreatedPasskey>()
    const r = rig({ createPasskey: made.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    r.flow.stop()
    r.flow.open(two)
    await flush()
    made.calls[0]!.resolve({ passkey: 'pk' })
    for (let i = 0; i < 4; i++) await flush()
    expect({
      accounts: r.services.openAccount.mock.calls.length,
      grants: r.services.grantGift.mock.calls.length,
      view: r.flow.get().name,
    }).toEqual({ accounts: 0, grants: 0, view: 'start' })
  })

  it('a passkey that failed after the flow was let go says nothing to the next one', async () => {
    const made = manual<CreatedPasskey>()
    const r = rig({ createPasskey: made.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    r.flow.stop()
    r.flow.open(two)
    await flush()
    made.calls[0]!.reject(new NewcomerError('cancelled'))
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'start', note: null })
  })
  it('the passkey step is told of the sign-out: its check reads false until the flow is let go, then true', async () => {
    const made = manual<CreatedPasskey>()
    const r = rig({ createPasskey: made.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    const stopped = r.services.createPasskey.mock.calls[0]![1] as
      | (() => boolean)
      | undefined
    const before = stopped?.()
    r.flow.open(one)
    const reopened = stopped?.()
    r.flow.stop()
    expect({ before, reopened, after: stopped?.() }).toEqual({
      before: false,
      reopened: false,
      after: true,
    })
  })

  it('a passkey step that sent nothing because of the sign-out ends quietly: no words, no account, no failure', async () => {
    const made = manual<CreatedPasskey>()
    const r = rig({ createPasskey: made.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    r.flow.stop()
    const left = r.flow.get()
    made.calls[0]!.reject(new NewcomerError('stopped'))
    for (let i = 0; i < 4; i++) await flush()
    // The view the sign-out left, unchanged by the answer: nothing said.
    expect({
      accounts: r.services.openAccount.mock.calls.length,
      view: r.flow.get(),
      phase: firstTip.get().phase,
    }).toEqual({ accounts: 0, view: left, phase: 'idle' })
  })
})

describe('a sign-out under way in this browser, before the passkey answers', () => {
  /** A press whose passkey is asked for, and the check it hands the step. */
  const pressed = async (signingOut: () => boolean) => {
    const made = manual<CreatedPasskey>()
    const r = rig({ createPasskey: made.fn }, { signingOut })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    const stopped = r.services.createPasskey.mock.calls[0]![1] as () => boolean
    return { r, made, stopped }
  }

  it('begun here, not yet answered by the server: the press sends nothing', async () => {
    let out = false
    const { r, stopped } = await pressed(() => out)
    const before = stopped()
    // This tab's sign-out starts; the flow is not let go until it ends.
    out = true
    expect({ before, after: stopped(), view: r.flow.get().name }).toEqual({
      before: false,
      after: true,
      view: 'prompting',
    })
  })

  it('begun in another tab: heard on the change to storage, and still stopped once that sign-out has ended', async () => {
    let out = false
    const { r, stopped } = await pressed(() => out)
    // The other tab erases the session while its marker is stored ...
    out = true
    r.flow.sessionChanged()
    // ... and then removes the marker: nothing reads as under way now.
    out = false
    r.flow.sessionChanged()
    expect(stopped()).toBe(true)
  })

  it('no sign-out: the press goes on', async () => {
    const { r, stopped } = await pressed(() => false)
    r.flow.sessionChanged()
    expect(stopped()).toBe(false)
  })

  it('a mark left under way before the press (an unfinished sign-out) stops nothing of it', async () => {
    const { r, stopped } = await pressed(() => true)
    r.flow.sessionChanged()
    expect(stopped()).toBe(false)
  })

  it('stopped so, the answer ends quietly: the start sheet with no note, and no account', async () => {
    let out = false
    const { r, made } = await pressed(() => out)
    out = true
    made.calls[0]!.reject(new NewcomerError('stopped'))
    for (let i = 0; i < 4; i++) await flush()
    expect({
      view: r.flow.get(),
      accounts: r.services.openAccount.mock.calls.length,
    }).toMatchObject({
      view: { name: 'start', note: null },
      accounts: 0,
    })
  })
})

describe("the page's flow reads the shell's sign-out", () => {
  const press = async () => {
    const made = manual<CreatedPasskey>()
    const r = rig({ createPasskey: made.fn })
    installNewcomerServices(r.services as never)
    resetPageFlow()
    const flow = pageFlow(r.services as never)
    flow.open(one)
    await flush()
    flow.create()
    await flush()
    return r.services.createPasskey.mock.calls[0]![1] as () => boolean
  }
  afterEach(async () => {
    const { setSigningOut } = await import('@/shell/signOut/state')
    setSigningOut(false)
    resetPageFlow()
  })

  it("this tab's sign-out, from its start", async () => {
    const stopped = await press()
    const before = stopped()
    const { setSigningOut } = await import('@/shell/signOut/state')
    setSigningOut(true)
    expect({ before, after: stopped() }).toEqual({ before: false, after: true })
  })

  it("another tab's: the session erased while the signed-in mark is stored", async () => {
    const stopped = await press()
    const before = stopped()
    const { SIGNED_IN_MARKER } = await import('@/shell/signOut/state')
    ;(window as unknown as { localStorage: Storage }).localStorage.setItem(
      SIGNED_IN_MARKER,
      '1'
    )
    expect({ before, after: stopped() }).toEqual({ before: false, after: true })
  })
})

describe('"another tab" after an account was made here', () => {
  it('Try again told "another tab", then that tab lets go: the same sign-in again, never a new passkey', async () => {
    const locks = browserLocks()
    let reader: string | null = 'acct'
    const a = rig(
      {
        grantGift: vi.fn(async () => ({
          ok: false as const,
          reason: 'network' as const,
        })),
      },
      { tab: 'tab-a', locks, sessionUser: () => reader }
    )
    const b = rig({}, { tab: 'tab-b', locks })
    a.flow.open(one)
    await flush()
    a.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    const refused = a.flow.get()
    // Tab a's sheet closes, so its lock goes; tab b's sheet opens on it.
    a.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    b.flow.open(one)
    await flush()
    // Signed out in another tab, with no event heard here; Try again.
    reader = null
    a.flow.open(one)
    await flush()
    a.flow.retry()
    await flush()
    const told = a.flow.get().name
    // Tab b lets go.
    b.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    expect({
      refused,
      told,
      after: a.flow.get(),
      passkeys: a.services.createPasskey.mock.calls.length,
    }).toEqual({
      refused: { name: 'refused', reason: 'network' },
      told: 'other-tab',
      after: { name: 'refused', reason: 'sign-in-again', why: 'signed-out' },
      passkeys: 1,
    })
  })
})

/** Web Locks shared by the tabs of one browser: a lock is held until its
 * holder's promise settles, and a request that waits is granted then, as a
 * browser does. `grantLater`: a free lock is granted after the request
 * returns, as a browser grants it, never inside the call. */
function browserLocks({ grantLater = false } = {}) {
  const held = new Set<string>()
  const queue: { name: string; grant: () => void }[] = []
  return () => ({
    async request(
      name: string,
      options: { ifAvailable?: boolean; signal?: AbortSignal },
      callback: (lock: unknown) => unknown
    ) {
      if (grantLater) await Promise.resolve()
      if (held.has(name)) {
        if (options.ifAvailable) return callback(null)
        await new Promise<void>((resolve, reject) => {
          const entry = { name, grant: resolve }
          queue.push(entry)
          options.signal?.addEventListener('abort', () => {
            const at = queue.indexOf(entry)
            if (at >= 0) queue.splice(at, 1)
            reject(new Error('AbortError'))
          })
        })
      }
      held.add(name)
      try {
        return await callback({ name })
      } finally {
        held.delete(name)
        const at = queue.findIndex((entry) => entry.name === name)
        if (at >= 0) queue.splice(at, 1)[0]!.grant()
      }
    },
  })
}

describe('the Web Lock goes when no first tip is under way or offered', () => {
  // The view after a press: 'away' when it went on (the passkey made),
  // 'other-tab' when another tab holds the lock.
  const pressIn = async (r: ReturnType<typeof rig>) => {
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    return r.flow.get().name
  }

  it('a sheet opened and closed before a passkey: another tab may start after a moment, not during a remount', async () => {
    const locks = browserLocks()
    const a = rig({}, { tab: 'tab-a', locks })
    const b = rig({}, { tab: 'tab-b', locks })
    a.flow.open(one)
    await flush()
    // A remount: closed and opened again at once. Tab a keeps the lock.
    a.flow.dismiss()
    a.flow.open(one)
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    const duringRemount = await pressIn(b)
    b.flow.dismiss()
    // Closed for good, before a passkey: the lock goes.
    a.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    expect({ duringRemount, closed: await pressIn(b) }).toEqual({
      duringRemount: 'other-tab',
      closed: 'away',
    })
  })

  it('a tab told "another tab" goes on at its next press once that tab lets go, with no reopening', async () => {
    const locks = browserLocks()
    const a = rig({}, { tab: 'tab-a', locks })
    const b = rig({}, { tab: 'tab-b', locks })
    a.flow.open(one)
    await flush()
    const first = await pressIn(b)
    a.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    // Still the same sheet in tab b: it offers the press again.
    const offered = b.flow.get().name
    b.flow.create()
    await flush()
    expect({ first, offered, next: b.flow.get().name }).toEqual({
      first: 'other-tab',
      offered: 'start',
      next: 'away',
    })
  })

  it('a waiting tab whose sheet closed waits no more: a third tab gets the lock', async () => {
    const locks = browserLocks()
    const a = rig({}, { tab: 'tab-a', locks })
    const b = rig({}, { tab: 'tab-b', locks })
    const c = rig({}, { tab: 'tab-c', locks })
    a.flow.open(one)
    await flush()
    b.flow.open(one)
    await flush()
    b.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    a.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    expect(await pressIn(c)).toBe('away')
  })

  it('a sheet the run closed and opened again: the old body closing after the new one opened lets nothing go, and Try again goes on here', async () => {
    const locks = browserLocks({ grantLater: true })
    let asks = 0
    const a = rig(
      {
        grantGift: vi.fn(
          async (): Promise<GiftResult> =>
            ++asks === 1 ? { ok: false, reason: 'empty' } : { ok: true }
        ),
      },
      { tab: 'tab-a', locks }
    )
    const before = {}
    a.flow.sheetShown(before)
    await pressIn(a)
    await vi.advanceTimersByTimeAsync(0)
    // The run ended not sent and opened the sheet again: the new body
    // shows, then the old one unmounts.
    const after = {}
    a.flow.sheetShown(after)
    a.flow.dismiss(before)
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    const shown = a.flow.get().name
    a.flow.retry()
    await flush()
    expect({ shown, retried: a.flow.get().name }).toEqual({
      shown: 'refused',
      retried: 'away',
    })
  })

  it('a sheet closed while its run is under way: the lock stays', async () => {
    const locks = browserLocks()
    const a = rig(
      { grantGift: vi.fn(() => new Promise<GiftResult>(() => {})) },
      { tab: 'tab-a', locks }
    )
    const b = rig({}, { tab: 'tab-b', locks })
    expect(await pressIn(a)).toBe('away')
    a.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    expect(await pressIn(b)).toBe('other-tab')
  })

  it('a run whose grant landed keeps the lock until its ready tip is written: a tab loading in between cannot start', async () => {
    const locks = browserLocks({ grantLater: true })
    const price = deferred<number | null>()
    const a = rig({ notePress: () => price.promise }, { tab: 'tab-a', locks })
    const b = rig({}, { tab: 'tab-b', locks })
    expect(await pressIn(a)).toBe('away')
    await vi.advanceTimersByTimeAsync(0)
    // The grant landed; the run waits for its press's price.
    const during = await pressIn(b)
    const aDuring = firstTip.get().phase
    price.resolve(0.12)
    await vi.advanceTimersByTimeAsync(0)
    expect({ during, aDuring, aAfter: firstTip.get().phase }).toEqual({
      during: 'other-tab',
      aDuring: 'opening',
      aAfter: 'ready',
    })
  })

  it('a run that ended ready: another tab may start', async () => {
    const locks = browserLocks()
    const a = rig({}, { tab: 'tab-a', locks })
    const b = rig({}, { tab: 'tab-b', locks })
    await pressIn(a)
    await vi.advanceTimersByTimeAsync(0)
    expect({ a: firstTip.get().phase, b: await pressIn(b) }).toEqual({
      a: 'ready',
      b: 'away',
    })
  })

  it('a run refused: kept while its sheet offers Try again, and let go when the reader closes it', async () => {
    const locks = browserLocks()
    const a = rig(
      {
        grantGift: vi.fn(
          async (): Promise<GiftResult> => ({ ok: false, reason: 'network' })
        ),
      },
      { tab: 'tab-a', locks }
    )
    const b = rig({}, { tab: 'tab-b', locks })
    await pressIn(a)
    // The refusal reopens the sheet, with Try again.
    a.flow.open(one)
    await flush()
    expect(a.flow.get()).toMatchObject({ name: 'refused', reason: 'network' })
    const offered = await pressIn(b)
    b.flow.dismiss()
    a.flow.dismiss()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    expect({ offered, closed: await pressIn(b) }).toEqual({
      offered: 'other-tab',
      closed: 'away',
    })
  })
})

describe("the store names the first tip for another article's bar", () => {
  it('its writer and title, while it opens and when it is ready', async () => {
    const gift = manual<GiftResult>()
    const r = rig({ grantGift: gift.fn })
    r.flow.open(one, { articleTitle: 'The Ledger' })
    await flush()
    r.flow.create()
    await flush()
    const opening = firstTip.get()
    gift.calls[0]!.resolve({ ok: true })
    await flush()
    const about = {
      amount: '$1',
      writer: one.writer,
      title: 'The Ledger',
    }
    expect({ opening, ready: firstTip.get() }).toMatchObject({
      opening: { phase: 'opening', about },
      ready: { phase: 'ready', about },
    })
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
    expect(r.flow.get()).toEqual({ name: 'preparing' })
    await flush()
    expect(r.services.createPasskey).not.toHaveBeenCalled()
    expect(r.services.prepare).toHaveBeenCalledTimes(2)
    // This tap went on the new challenge: one more tap, said so.
    expect(r.flow.get()).toEqual({ name: 'start', note: 'tap-again' })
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

describe('bounded: every wait ends, and nothing is replayed without end', () => {
  it('a failed answer after the registration was sent: one resend, then the sign-in, never a replay', async () => {
    const r = rig({
      openAccount: vi.fn(() => Promise.reject(new NewcomerError('failed'))),
      signInWithPasskey: vi.fn(async () => ({ account: 'acct' })),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      sends: r.services.openAccount.mock.calls.length,
      signIns: r.services.signInWithPasskey.mock.calls.length,
      passkeys: r.services.createPasskey.mock.calls.length,
      bar: firstTip.get().phase,
    }).toEqual({ sends: 2, signIns: 1, passkeys: 1, bar: 'ready' })
  })

  it('Try again on a page another account signed out: the resend is refused there, and the sheet says to load the page, with no sign-in and no new passkey', async () => {
    const r = rig({
      openAccount: vi
        .fn()
        .mockRejectedValueOnce(new NewcomerError('network'))
        .mockRejectedValueOnce(new NewcomerError('page-retired')),
      signInWithPasskey: vi.fn(async () => ({ account: 'acct' })),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      view: r.flow.get(),
      sends: r.services.openAccount.mock.calls.length,
      signIns: r.services.signInWithPasskey.mock.calls.length,
      passkeys: r.services.createPasskey.mock.calls.length,
    }).toEqual({
      view: { name: 'page-retired' },
      sends: 2,
      signIns: 0,
      passkeys: 1,
    })
    // The saved passkey may have made the account: a later try signs in
    // with it, never with a new one.
    expect(r.flow.retrySignsIn()).toBe(true)
  })

  it('a prepare that fails says offline only when the network did not answer', async () => {
    const seen: unknown[] = []
    for (const kind of ['network', 'failed', 'page-retired'] as const) {
      const r = rig({
        prepare: vi.fn(() => Promise.reject(new NewcomerError(kind))),
      })
      r.flow.open(one)
      for (let i = 0; i < 3; i++) await flush()
      seen.push(r.flow.get())
    }
    expect(seen).toEqual([
      { name: 'start', note: 'offline' },
      { name: 'start', note: 'not-started' },
      // A retired page asks for no challenge: said, never "not started".
      { name: 'start', note: 'page-retired' },
    ])
  })

  it('once a passkey exists, Try again sends the press that made it, not a later one', async () => {
    const r = rig({
      grantGift: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, reason: 'network' })
        .mockResolvedValue({ ok: true }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'refused', reason: 'network' })
    // Another line, another amount, pressed on the page meanwhile.
    r.flow.open(two)
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    const ready = firstTip.get()
    expect(
      ready.phase === 'ready'
        ? { line: ready.passage?.text, cents: ready.amount.cents }
        : ready.phase
    ).toEqual({ line: 'Line one.', cents: 100 })
  })

  it('a grant with no answer is asked for GRANT_ASK_LIMIT_MS, then ends as not sent', async () => {
    const r = rig({
      grantGift: vi.fn(() => Promise.reject(new Error('fetch failed'))),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(
      GRANT_ASK_LIMIT_MS + PENDING_SLOW_RETRY_MS
    )
    const asks = r.services.grantGift.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect({
      view: r.flow.get(),
      bar: firstTip.get().phase,
      askedAfter: r.services.grantGift.mock.calls.length - asks,
    }).toEqual({
      view: { name: 'refused', reason: 'unanswered' },
      bar: 'refused',
      askedAfter: 0,
    })
  })

  it('the account still not open at the limit: ends as not open, though the last ask had no answer', async () => {
    let asks = 0
    const r = rig({
      grantGift: vi.fn((): Promise<GiftResult> => {
        asks += 1
        return asks === 1
          ? Promise.resolve({ ok: 'pending', account: 'not-open' })
          : Promise.reject(new Error('fetch failed'))
      }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(
      GRANT_ASK_LIMIT_MS + PENDING_SLOW_RETRY_MS
    )
    expect({ view: r.flow.get(), bar: firstTip.get() }).toEqual({
      view: { name: 'refused', reason: 'not-open' },
      // Its account may still open: the bar offers the tip again.
      bar: expect.objectContaining({ phase: 'refused', again: true }),
    })
  })

  it('the account open and the grant still waiting at the limit: not called not open', async () => {
    let asks = 0
    const r = rig({
      grantGift: vi.fn(async (): Promise<GiftResult> => {
        asks += 1
        return asks === 1
          ? { ok: 'pending', account: 'not-open' }
          : { ok: 'pending' }
      }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    await vi.advanceTimersByTimeAsync(
      GRANT_ASK_LIMIT_MS + PENDING_SLOW_RETRY_MS
    )
    expect({ view: r.flow.get(), bar: firstTip.get() }).toEqual({
      view: { name: 'refused', reason: 'unanswered' },
      bar: expect.objectContaining({ phase: 'refused', again: true }),
    })
  })

  it.each([
    ['not open', true],
    ['open', false],
  ])(
    'the wait ends with the account %s: the next start is told so',
    async (_, shut) => {
      const noted = vi.spyOn(firstTipWriter, 'accountOpened')
      try {
        const r = rig(
          {
            openAccount: vi.fn(
              async (): Promise<OpenedAccount> => ({
                account: 'cred-1',
                user: 'reader-1',
              })
            ),
            grantGift: vi.fn(
              async (): Promise<GiftResult> =>
                shut
                  ? { ok: 'pending', account: 'not-open' }
                  : { ok: 'pending' }
            ),
          },
          { sessionUser: () => 'reader-1' }
        )
        r.flow.open(one)
        await flush()
        r.flow.create()
        await flush()
        const state = firstTip.get()
        const id = 'id' in state ? state.id : ''
        noted.mockClear()
        await vi.advanceTimersByTimeAsync(
          GRANT_ASK_LIMIT_MS + PENDING_SLOW_RETRY_MS
        )
        expect({ bar: firstTip.get(), noted: noted.mock.calls }).toEqual({
          bar: expect.objectContaining({ phase: 'refused', id, again: true }),
          noted: shut ? [[id, 'reader-1', undefined, true]] : [],
        })
      } finally {
        noted.mockRestore()
      }
    }
  )

  it('a definite refusal thrown by the grant ends at once, not as a wait', async () => {
    const r = rig({
      grantGift: vi.fn(() =>
        Promise.reject(new NewcomerError('accounts-paused'))
      ),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      view: r.flow.get(),
      asks: r.services.grantGift.mock.calls.length,
    }).toEqual({ view: { name: 'refused', reason: 'paused' }, asks: 1 })
    // The server said no: the bar does not offer the same tip again.
    expect(firstTip.get()).toMatchObject({ phase: 'refused' })
    expect(firstTip.get()).not.toHaveProperty('again')
  })

  it('a grant that lands after sign-out writes nothing for the next person', async () => {
    const gg = manual<GiftResult>()
    const r = rig({ grantGift: gg.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 3; i++) await flush()
    expect(gg.fn).toHaveBeenCalledTimes(1)
    r.flow.stop()
    gg.calls[0]!.resolve({ ok: true })
    for (let i = 0; i < 4; i++) await flush()
    expect(firstTip.get().phase).toBe('idle')
    expect(phases).not.toContain('ready')
  })

  it('another tab signed another reader in while the account opened: the run ends as another account, and no grant is asked under their session', async () => {
    const r = rig(
      {
        openAccount: vi.fn(async () => ({ account: 'acct', user: 'user-new' })),
      },
      // Another tab signed in meanwhile: the page's session is someone else.
      { sessionUser: () => 'someone-else' }
    )
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      view: r.flow.get(),
      asks: r.services.grantGift.mock.calls.length,
      tip: firstTip.get().phase,
    }).toEqual({
      view: { name: 'refused', reason: 'reader-changed' },
      asks: 0,
      tip: 'refused',
    })
  })

  it('the ready tip carries the user the account opened as', async () => {
    const r = rig(
      {
        openAccount: vi.fn(async () => ({ account: 'acct', user: 'user-new' })),
      },
      { sessionUser: () => 'user-new' }
    )
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    const ready = firstTip.get()
    expect(ready.phase === 'ready' ? ready.account : ready.phase).toBe(
      'user-new'
    )
  })

  it('an account answer that names no user: no reader for the run, so it ends as "sign in again", asks nothing, and clears nothing here', async () => {
    giftMark.set('someone')
    const r = rig(
      {
        openAccount: vi.fn(async () => ({ account: 'acct', user: undefined })),
      },
      { sessionUser: () => 'someone' }
    )
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      view: r.flow.get(),
      asks: r.services.grantGift.mock.calls.length,
      forgot: r.services.forgetGiftKey.mock.calls.length,
      mark: giftMark.had('someone'),
    }).toEqual({
      view: { name: 'refused', reason: 'sign-in-again', why: 'no-reader' },
      asks: 0,
      forgot: 0,
      mark: true,
    })
    giftMark.clear()
  })

  it("the practice money's mark is the run reader's, never whoever the services name when the grant answers", async () => {
    giftMark.clear()
    const r = rig({ account: () => 'someone-else' } as never)
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      tip: firstTip.get().phase,
      theirs: giftMark.had('acct'),
      notOthers: giftMark.had('someone-else'),
    }).toEqual({ tip: 'ready', theirs: true, notOthers: false })
    giftMark.clear()
  })

  it('no session here when the run checks its reader (signed out in another tab): "sign in again", nothing asked, nothing cleared', async () => {
    let who: string | null = 'acct'
    giftMark.set('acct')
    const grantGift = vi.fn(
      async (): Promise<GiftResult> => ({ ok: 'pending' })
    )
    const r = rig({ grantGift }, { sessionUser: () => who })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    who = null
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
    expect({
      view: r.flow.get(),
      asks: grantGift.mock.calls.length,
      forgot: r.services.forgetGiftKey.mock.calls.length,
      mark: giftMark.had('acct'),
    }).toEqual({
      view: { name: 'refused', reason: 'sign-in-again', why: 'signed-out' },
      asks: 1,
      forgot: 0,
      mark: true,
    })
    giftMark.clear()
  })

  it('signed out in another tab, then "Sign in and tip": the sign-in with the run\'s own passkey, then the tip', async () => {
    let who: string | null = 'acct'
    let n = 0
    const grantGift = vi.fn(
      async (input: { sent?: () => void }): Promise<GiftResult> => {
        if (++n === 1) return { ok: 'pending' }
        input.sent?.()
        return { ok: true }
      }
    )
    const signInWithPasskey = vi.fn(async () => {
      who = 'acct'
      return { account: 'acct' }
    })
    const r = rig({ grantGift, signInWithPasskey }, { sessionUser: () => who })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    who = null
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
    const ended = r.flow.get()
    r.flow.retry()
    for (let i = 0; i < 6; i++) await flush()
    expect({
      ended,
      signIns: signInWithPasskey.mock.calls.length,
      tip: firstTip.get().phase,
    }).toEqual({
      ended: { name: 'refused', reason: 'sign-in-again', why: 'signed-out' },
      signIns: 1,
      tip: 'ready',
    })
  })

  it('signed out in another tab, then "Sign in and tip" whose sign-in fails: no tip, the same screen offers the sign-in again', async () => {
    let who: string | null = 'acct'
    const grantGift = vi.fn(
      async (): Promise<GiftResult> => ({ ok: 'pending' })
    )
    const signInWithPasskey = vi.fn(async () => {
      throw new Error('The session held here did not end')
    })
    const r = rig({ grantGift, signInWithPasskey }, { sessionUser: () => who })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    who = null
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
    const asked = grantGift.mock.calls.length
    r.flow.retry()
    for (let i = 0; i < 6; i++) await flush()
    expect({
      view: r.flow.get(),
      signIns: signInWithPasskey.mock.calls.length,
      grants: grantGift.mock.calls.length - asked,
      tip: firstTip.get().phase,
    }).toEqual({
      view: { name: 'refused', reason: 'sign-in-again', why: 'signed-out' },
      signIns: 1,
      grants: 0,
      tip: expect.not.stringMatching(/^(ready|sending|sent)$/),
    })
  })

  it('the passkey step named no one: "Sign in and tip" takes the user from the run\'s own passkey sign-in, once', async () => {
    const signInWithPasskey = vi.fn(async () => ({ account: 'acct' }))
    const r = rig({
      openAccount: vi.fn(async () => ({ account: 'acct', user: undefined })),
      signInWithPasskey,
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    r.flow.retry()
    for (let i = 0; i < 6; i++) await flush()
    const tip = firstTip.get()
    expect({
      signIns: signInWithPasskey.mock.calls.length,
      tip: tip.phase === 'ready' ? tip.account : tip.phase,
    }).toEqual({ signIns: 1, tip: 'acct' })
  })

  it("after a sign-out elsewhere, the sheet opened again: another reader gets their own start, the run's reader back is not told they are signed out", async () => {
    const signedOutRun = async () => {
      let who: string | null = 'acct'
      const grantGift = vi.fn(
        async (): Promise<GiftResult> => ({ ok: 'pending' })
      )
      const r = rig({ grantGift }, { sessionUser: () => who })
      r.flow.open(one)
      await flush()
      r.flow.create()
      await flush()
      who = null
      await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
      return { r, as: (user: string) => (who = user) }
    }
    giftMark.set('acct')
    const other = await signedOutRun()
    other.as('someone-else')
    other.r.flow.open(one)
    for (let i = 0; i < 4; i++) await flush()
    const forOther = {
      view: other.r.flow.get().name,
      forgot: other.r.services.forgetGiftKey.mock.calls.map((c) => c[0]),
      mark: giftMark.had('acct'),
    }
    const back = await signedOutRun()
    back.as('acct')
    back.r.flow.open(one)
    await flush()
    expect({ forOther, forBack: back.r.flow.get() }).toEqual({
      forOther: {
        view: 'start',
        forgot: [{ reader: 'acct' }],
        mark: false,
      },
      forBack: { name: 'refused', reason: 'sign-in-again', why: 'back' },
    })
  })

  it("a press's renewal sign-in that names another account asks no key for anyone", async () => {
    const registerGiftKey = vi.fn(
      async (): Promise<GiftKeyResult> => ({ ok: true })
    )
    const signInWithPasskey = vi.fn(async () => ({
      account: 'acct',
      user: 'someone-else',
    }))
    const r = rig({
      registerGiftKey,
      signInWithPasskey,
      accountPasskey: async () => 'cred-own',
      readySignIn: vi.fn(),
    })
    r.flow.refusedHere(one, 'sign-in-again')
    await flush()
    const offered = r.flow.canSignInAgain()
    r.flow.retry()
    for (let i = 0; i < 6; i++) await flush()
    expect({
      offered,
      signIns: signInWithPasskey.mock.calls.length,
      keys: registerGiftKey.mock.calls.length,
      view: r.flow.get(),
    }).toEqual({
      offered: true,
      signIns: 1,
      keys: 0,
      view: { name: 'refused', reason: 'other-account' },
    })
  })

  it("a press's renewal names only the pressing reader's passkey: with another session here, none, and it says the reader changed", async () => {
    const readySignIn = vi.fn()
    const r = rig(
      { accountPasskey: async () => 'cred-theirs', readySignIn },
      { sessionUser: () => 'someone-else' }
    )
    r.flow.refusedHere(one, 'sign-in-again', 'acct')
    for (let i = 0; i < 3; i++) await flush()
    expect({
      view: r.flow.get(),
      renewal: r.flow.renewal(),
      readied: readySignIn.mock.calls,
    }).toEqual({
      view: { name: 'refused', reason: 'reader-changed' },
      renewal: null,
      readied: [],
    })
  })

  it('a sheet opened again after a sign-out elsewhere keeps its lock: a press in another tab waits', async () => {
    const locks = browserLocks()
    let who: string | null = 'acct'
    const a = rig(
      {
        grantGift: vi.fn(async (): Promise<GiftResult> => ({ ok: 'pending' })),
      },
      { tab: 'tab-a', locks, sessionUser: () => who }
    )
    const b = rig({}, { tab: 'tab-b', locks })
    a.flow.open(one)
    await flush()
    a.flow.create()
    await flush()
    who = null
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
    // Another reader signs in, and tab a's sheet opens on their start.
    who = 'someone-else'
    a.flow.open(one)
    for (let i = 0; i < 3; i++) await flush()
    b.flow.open(one)
    await flush()
    b.flow.create()
    await flush()
    expect({ a: a.flow.get().name, b: b.flow.get().name }).toEqual({
      a: 'start',
      b: 'other-tab',
    })
  })

  it("a renewal sign-in whose user cannot be read yet keeps its view: nothing said, nothing of the reader's cleared", async () => {
    giftMark.set('acct')
    const r = rig({
      accountPasskey: async () => 'cred-own',
      readySignIn: vi.fn(),
      signInWithPasskey: vi.fn(async () => ({
        account: 'acct',
        user: undefined,
      })),
    })
    r.flow.refusedHere(one, 'sign-in-again', 'acct')
    for (let i = 0; i < 3; i++) await flush()
    r.flow.retry()
    for (let i = 0; i < 6; i++) await flush()
    expect({
      view: r.flow.get(),
      renewal: r.flow.renewal(),
      forgot: r.services.forgetGiftKey.mock.calls.length,
      mark: giftMark.had('acct'),
    }).toEqual({
      view: { name: 'refused', reason: 'sign-in-again', why: 'renewal' },
      renewal: { looked: true, found: true, busy: false },
      forgot: 0,
      mark: true,
    })
    giftMark.clear()
  })

  it('a renewal tapped before its challenge is here: the same tap opens the prompt as it comes', async () => {
    let come!: () => void
    const ready = new Promise<void>((ok) => (come = ok))
    let here = false
    const signInWithPasskey = vi.fn(async () => {
      if (!here) throw new NewcomerError('not-ready', undefined, { ready })
      return { account: 'acct' }
    })
    const r = rig({
      accountPasskey: async () => 'cred-own',
      readySignIn: vi.fn(),
      signInWithPasskey,
    })
    r.flow.refusedHere(one, 'sign-in-again', 'acct')
    for (let i = 0; i < 3; i++) await flush()
    r.flow.retry()
    for (let i = 0; i < 6; i++) await flush()
    const early = {
      view: r.flow.get(),
      busy: r.flow.renewal()?.busy,
      prompts: signInWithPasskey.mock.calls.length,
    }
    here = true
    come()
    for (let i = 0; i < 6; i++) await flush()
    expect({ early, prompts: signInWithPasskey.mock.calls.length }).toEqual({
      early: {
        view: { name: 'refused', reason: 'sign-in-again', why: 'renewal' },
        busy: false,
        prompts: 1,
      },
      prompts: 2,
    })
  })

  it('a renewal tapped before its challenge is here, and another account signs in elsewhere: no prompt by itself', async () => {
    let who = 'acct'
    let come!: () => void
    const ready = new Promise<void>((ok) => (come = ok))
    const signInWithPasskey = vi.fn(async () => {
      throw new NewcomerError('not-ready', undefined, { ready })
    })
    const r = rig(
      {
        accountPasskey: async () => 'cred-own',
        readySignIn: vi.fn(),
        signInWithPasskey,
      },
      { sessionUser: () => who }
    )
    r.flow.refusedHere(one, 'sign-in-again', 'acct')
    for (let i = 0; i < 3; i++) await flush()
    r.flow.retry()
    for (let i = 0; i < 6; i++) await flush()
    who = 'someone-else'
    come()
    for (let i = 0; i < 6; i++) await flush()
    expect({
      prompts: signInWithPasskey.mock.calls.length,
      busy: r.flow.renewal()?.busy,
    }).toEqual({ prompts: 1, busy: false })
  })

  it("another reader signed in before the renewal's passkey was named: the sheet says the reader changed", async () => {
    let who = 'acct'
    let name!: (credential: string) => void
    const r = rig(
      {
        accountPasskey: () => new Promise<string | null>((r) => (name = r)),
        readySignIn: vi.fn(),
      },
      { sessionUser: () => who }
    )
    r.flow.refusedHere(one, 'sign-in-again', 'acct')
    await flush()
    who = 'someone-else'
    name('cred-own')
    for (let i = 0; i < 3; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'refused', reason: 'reader-changed' })
  })

  it('a renewal whose key step fails, or whose reader changes during it, never leaves the button loading', async () => {
    const run = async (during: (r: ReturnType<typeof rig>) => void) => {
      let who = 'acct'
      const r = rig(
        {
          accountPasskey: async () => 'cred-own',
          readySignIn: vi.fn(),
          signInWithPasskey: vi.fn(async () => ({
            account: 'acct',
            user: 'acct',
          })),
        },
        { sessionUser: () => who }
      )
      during({
        ...r,
        services: Object.assign(r.services, {
          setWho: (w: string) => (who = w),
        }),
      } as never)
      r.flow.refusedHere(one, 'sign-in-again', 'acct')
      for (let i = 0; i < 3; i++) await flush()
      r.flow.retry()
      for (let i = 0; i < 8; i++) await flush()
      return { view: r.flow.get().name, renewal: r.flow.renewal() }
    }
    // The key step throws (its account read fails).
    const threw = await run((r) => {
      let reads = 0
      r.services.account = (() => {
        if (++reads > 0 && r.flow.renewal()?.busy) throw new Error('no read')
        return 'acct'
      }) as never
    })
    // Another reader signs in while the key is asked for.
    const changed = await run((r) => {
      r.services.registerGiftKey = vi.fn(async () => {
        ;(r.services as unknown as { setWho: (w: string) => void }).setWho(
          'someone-else'
        )
        return { ok: true }
      }) as never
    })
    expect({ threw, changed }).toEqual({
      threw: {
        view: 'refused',
        renewal: { looked: true, found: true, busy: false },
      },
      changed: { view: 'refused', renewal: null },
    })
  })

  it('a renewal that finished: the sheet\'s close resets it with no redraw, and a press made while it closes keeps its "Sending"', async () => {
    const draws: string[] = []
    const r = rig({
      accountPasskey: async () => 'cred-own',
      readySignIn: vi.fn(),
      signInWithPasskey: vi.fn(async () => ({ account: 'acct', user: 'acct' })),
    })
    r.flow.refusedHere(one, 'sign-in-again', 'acct')
    for (let i = 0; i < 3; i++) await flush()
    firstTipWriter.set({ phase: 'refused', id: 'p1', articleId: 'a1' })
    r.flow.retry()
    for (let i = 0; i < 8; i++) await flush()
    // A press while the sheet's exit animation runs.
    firstTipWriter.set({
      phase: 'opening',
      id: 'p2',
      articleId: 'a1',
      passage: one.passage,
      amount: one.amount,
      detail: '',
    })
    const stop = r.flow.subscribe(() => draws.push(r.flow.get().name))
    r.flow.dismiss()
    stop()
    expect({
      bar: firstTip.get().phase,
      view: r.flow.get().name,
      drawnOnClose: draws.filter((d) => d === 'refused'),
      renewal: r.flow.renewal(),
    }).toEqual({
      bar: 'opening',
      view: 'preparing',
      drawnOnClose: [],
      renewal: null,
    })
  })

  it('a "none" start that turns available prepares a registration, then shows the start', async () => {
    let answer: Prepared = {
      create: null,
      mode: 'none',
      gift: { cents: 0, display: '$0.00' } as never,
      perTip: gift,
    }
    let flip!: (available: boolean) => void
    const prepare = vi.fn(async (): Promise<Prepared> => answer)
    const r = rig({
      prepare,
      watchAvailable: (cb: (available: boolean) => void) => {
        flip = cb
        return () => {}
      },
    } as never)
    r.flow.open(one)
    for (let i = 0; i < 3; i++) await flush()
    const stop = r.flow.watch()
    const before = r.flow.get().name
    answer = { create: 'challenge-2', mode: 'grant', gift, perTip: gift }
    flip(true)
    for (let i = 0; i < 3; i++) await flush()
    stop()
    expect({
      before,
      prepares: prepare.mock.calls.length,
      after: r.flow.get().name,
      create: r.flow.prepared()?.create,
    }).toEqual({
      before: 'no-gift',
      prepares: 2,
      after: 'start',
      create: 'challenge-2',
    })
  })

  describe("a pending grant is asked at the next tick, or soon after the reader's money state changes", () => {
    const pendingThenOk = () => {
      let n = 0
      return vi.fn(
        async (input: { sent?: () => void }): Promise<GiftResult> => {
          if (++n === 1) return { ok: 'pending' }
          input.sent?.()
          return { ok: true }
        }
      )
    }
    /** A stand-in watch: `change()` makes the value differ from the mark. */
    const stubWatch = () => {
      let fire: (() => void) | null = null
      const w = {
        mark: vi.fn(),
        close: vi.fn(),
        changed: vi.fn(
          (signal: AbortSignal) =>
            new Promise<void>((resolve) => {
              fire = resolve
              signal.addEventListener('abort', () => (fire = null))
            })
        ),
        change: () => fire?.(),
        // No gift in these cases.
        funded: vi.fn(() => new Promise<void>(() => {})),
      }
      return w
    }
    const started = async (grantGift = pendingThenOk()) => {
      const w = stubWatch()
      const r = rig({ grantGift, grantWatch: () => w } as never)
      r.flow.open(one)
      await flush()
      r.flow.create()
      for (let i = 0; i < 4; i++) await flush()
      return { r, grantGift, w }
    }

    it('nothing changes: no extra ask before the tick, the ask at the tick, a mark at each ask, and the watch let go at the end', async () => {
      const { grantGift, w } = await started()
      await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS - 100)
      const beforeTick = grantGift.mock.calls.length
      await vi.advanceTimersByTimeAsync(200)
      for (let i = 0; i < 4; i++) await flush()
      expect({
        beforeTick,
        atTick: grantGift.mock.calls.length,
        marks: w.mark.mock.calls.length,
        closed: w.close.mock.calls.length > 0,
        tip: firstTip.get().phase,
      }).toEqual({
        beforeTick: 1,
        atTick: 2,
        marks: 2,
        closed: true,
        tip: 'ready',
      })
    })

    it('a change asks at once once 500 ms have passed since the last ask, and not sooner', async () => {
      const { grantGift, w } = await started()
      // A change 100 ms after the ask: held until the floor.
      await vi.advanceTimersByTimeAsync(100)
      w.change()
      await flush()
      const at100 = grantGift.mock.calls.length
      await vi.advanceTimersByTimeAsync(CHANGE_FLOOR_MS - 100 + 10)
      for (let i = 0; i < 4; i++) await flush()
      expect({ at100, atFloor: grantGift.mock.calls.length }).toEqual({
        at100: 1,
        atFloor: 2,
      })
    })

    it('a run that ends while it waits lets its watch go at once, and asks nothing more', async () => {
      const grantGift = vi.fn(
        async (): Promise<GiftResult> => ({ ok: 'pending' })
      )
      const { r, w } = await started(grantGift)
      await vi.advanceTimersByTimeAsync(200)
      r.flow.stop()
      for (let i = 0; i < 3; i++) await flush()
      const closedAt200 = w.close.mock.calls.length > 0
      await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS * 2)
      expect({ closedAt200, asks: grantGift.mock.calls.length }).toEqual({
        closedAt200: true,
        asks: 1,
      })
    })
  })

  it('a sign-in prompt closed after "signed out" keeps saying so', async () => {
    let who: string | null = 'acct'
    const grantGift = vi.fn(
      async (): Promise<GiftResult> => ({ ok: 'pending' })
    )
    const signInWithPasskey = vi.fn(async () => {
      throw new NewcomerError('cancelled')
    })
    const r = rig({ grantGift, signInWithPasskey }, { sessionUser: () => who })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    who = null
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect({
      signIns: signInWithPasskey.mock.calls.length,
      view: r.flow.get(),
    }).toEqual({
      signIns: 1,
      view: { name: 'refused', reason: 'sign-in-again', why: 'signed-out' },
    })
  })

  it("another reader signed in: the clean-up is the run reader's only (their keys by their own account, the mark only if theirs)", async () => {
    let who = 'acct'
    giftMark.set('someone-else')
    const grantGift = vi.fn(
      async (): Promise<GiftResult> => ({ ok: 'pending' })
    )
    const r = rig({ grantGift }, { sessionUser: () => who })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    who = 'someone-else'
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
    expect({
      view: r.flow.get(),
      forgot: r.services.forgetGiftKey.mock.calls,
      theirMark: giftMark.had('someone-else'),
    }).toEqual({
      view: { name: 'refused', reason: 'reader-changed' },
      forgot: [[{ reader: 'acct' }]],
      theirMark: true,
    })
    giftMark.clear()
  })
})

describe('one press, one tip: the sheet names the tip Try again sends', () => {
  it('a lost answer, then a press for $10 on another article: the sheet and Try again are the first $1 tip', async () => {
    const elsewhere = tipIntent({
      path: '/mara/notes',
      articleId: 'a2',
      passage: null,
      amount: { cents: 1000, display: '$10.00', short: '$10' },
      writer: 'Mara Ito',
    }) as TipIntent
    const r = rig(
      {
        openAccount: vi
          .fn()
          .mockRejectedValueOnce(new NewcomerError('network'))
          .mockResolvedValue({ account: 'acct', user: 'user-1' }),
      },
      // Signed in as the account's user.
      { sessionUser: () => 'user-1' }
    )
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    r.flow.open(elsewhere)
    const shown = r.flow.shown(elsewhere)
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    const ready = firstTip.get()
    expect({
      shown: { article: shown.articleId, cents: shown.amount.cents },
      sent:
        ready.phase === 'ready'
          ? { article: ready.articleId, cents: ready.amount.cents }
          : ready.phase,
    }).toEqual({
      shown: { article: 'a1', cents: 100 },
      sent: { article: 'a1', cents: 100 },
    })
  })
})

describe('the gift comes about when the page stops waiting', () => {
  type Ask = {
    tip: FirstTipRequest
    sent: () => void
    waiting: () => void
  }
  const prepared = { prepareId: 'p1' } as never
  const session = 'acct|s1'
  const line = { articleId: 'a1', amountCents: 100, highlight: one.passage! }
  beforeEach(() => {
    tokenNames(session)
  })
  afterEach(() => {
    leftTips.clear()
    tokenNames(null)
  })
  /** Pressed, and its gift's ask is with the server: it left at once, and
   * the test answers it by hand. */
  async function asking() {
    const gg = manual<GiftResult>()
    const r = rig({ grantGift: gg.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    const ask = (n: number) => gg.fn.mock.calls[n]![0] as Ask
    ask(0).sent()
    return { ...r, gg, ask }
  }
  /** What the server may hold for this page, and what a press of the same
   * tip would go under. */
  const state = () => {
    const bar = firstTip.get()
    return {
      bar: bar.phase,
      first: bar.phase === 'ready' ? bar.first?.requestId : undefined,
      left: leftTips.find(session, line)?.requestId,
    }
  }
  /** From the press to `ms` past the limit. */
  const past = (ms: number) =>
    vi.advanceTimersByTimeAsync(GRANT_ASK_LIMIT_MS + ms)

  it('the answer comes 200 ms after the limit, with the tip prepared: ready, and never called not sent', async () => {
    const r = await asking()
    await past(200)
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    for (let i = 0; i < 4; i++) await flush()
    const bar = firstTip.get()
    const id = r.ask(0).tip.requestId
    expect({
      ...state(),
      prepared: bar.phase === 'ready' ? bar.first?.prepared : undefined,
      asks: r.gg.fn.mock.calls.length,
      ended: phases.includes('refused'),
    }).toEqual({
      bar: 'ready',
      first: id,
      // Another control's press of it goes under the same request.
      left: id,
      prepared,
      asks: 1,
      ended: false,
    })
  })

  it('the answer never comes: the end is said half a minute later, and the tip can be sent under its request', async () => {
    const r = await asking()
    await past(GRANT_LAST_ANSWER_MS - 1_000)
    expect(state()).toMatchObject({ bar: 'opening', left: undefined })
    await vi.advanceTimersByTimeAsync(2_000)
    expect({ ...state(), view: r.flow.get() }).toEqual({
      bar: 'refused',
      first: undefined,
      left: r.ask(0).tip.requestId,
      view: { name: 'refused', reason: 'unanswered' },
    })
  })

  it('the answer comes after that end: nothing changes here, and the next press still goes under its request', async () => {
    const r = await asking()
    await past(GRANT_LAST_ANSWER_MS + 1_000)
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    for (let i = 0; i < 4; i++) await flush()
    expect(state()).toEqual({
      bar: 'refused',
      first: undefined,
      left: r.ask(0).tip.requestId,
    })
  })

  it('the server said to wait: the end is said at the limit, or as it says so after it', async () => {
    const atLimit = await asking()
    atLimit.ask(0).waiting()
    await past(2)
    expect(atLimit.flow.get()).toEqual({
      name: 'refused',
      reason: 'unanswered',
    })
    atLimit.flow.stop()
    leftTips.clear()
    const after = await asking()
    await past(5_000)
    expect(after.flow.get().name).not.toBe('refused')
    after.ask(0).waiting()
    for (let i = 0; i < 4; i++) await flush()
    expect(after.flow.get()).toEqual({ name: 'refused', reason: 'unanswered' })
  })

  it('"Try again" asks under the same request, so the server never holds two', async () => {
    const r = await asking()
    await past(GRANT_LAST_ANSWER_MS + 1_000)
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    const id = r.ask(0).tip.requestId
    // A press of its own, which names the first one.
    const [first, again] = [r.ask(0).tip.press!, r.ask(1).tip.press!]
    expect(first).toEqual({ id: expect.any(String), names: [] })
    expect(again).toEqual({
      id: expect.any(String),
      names: [first.id],
      first: first.id,
    })
    expect(again.id).not.toBe(first.id)
    // Ended again before its ask left (the page closed): still that one.
    expect({ again: r.ask(1).tip.requestId, left: state().left }).toEqual({
      again: id,
      left: id,
    })
    r.ask(1).sent()
    r.gg.calls[1]!.resolve({ ok: true, prepared })
    for (let i = 0; i < 4; i++) await flush()
    expect(state()).toEqual({ bar: 'ready', first: id, left: id })
  })

  it.each(['under the id that asked', 'under another id of it'])(
    'the answer says that this very tip was sent before, %s: said as sent, nothing goes to the bar, and no press goes on with it',
    async (under) => {
      const r = await asking()
      await past(GRANT_LAST_ANSWER_MS + 1_000)
      r.flow.retry()
      for (let i = 0; i < 4; i++) await flush()
      const id = r.ask(0).tip.requestId
      r.ask(1).sent()
      // A press in another tab stopped, and leaves the same tip meanwhile.
      leftTips.leave(session, {
        ...leftOfFirst(r.ask(1).tip),
        names: ['other'],
      })
      expect(leftTips.has(session, id)).toBe(true)
      const before = toastStore.get().length
      r.gg.calls[1]!.resolve({
        ok: true,
        accepted: {
          accepted: true,
          requestId: under === 'under the id that asked' ? id : 'another-id',
          receipt: { receiptId: 'r1' },
          revision: null,
        },
      })
      for (let i = 0; i < 4; i++) await flush()
      const told = toastStore.get().slice(before)
      expect({ ...state(), told: told.map(({ title }) => title) }).toEqual({
        bar: 'idle',
        first: undefined,
        left: undefined,
        told: [expect.stringMatching(/^Sent \$1 to /)],
      })
      expect(phases).not.toContain('ready')
      // Each ask of it is over: nothing is asked for again.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(r.gg.fn).toHaveBeenCalledTimes(2)
      expect(leftTips.has(session, id)).toBe(false)
    }
  )

  it('its tip was sent meanwhile: the next first tip of the same line is a new request', async () => {
    const r = await asking()
    await past(GRANT_LAST_ANSWER_MS + 1_000)
    leftTips.take(r.ask(0).tip.requestId)
    await vi.advanceTimersByTimeAsync(1)
    r.flow.retry()
    for (let i = 0; i < 4; i++) await flush()
    expect(r.ask(1).tip.requestId).not.toBe(r.ask(0).tip.requestId)
  })

  it('no request left this browser: nothing is kept', async () => {
    const r = rig({ grantGift: vi.fn(() => new Promise<never>(() => {})) })
    r.flow.open(one)
    await flush()
    r.flow.create()
    for (let i = 0; i < 4; i++) await flush()
    await past(2)
    expect({ view: r.flow.get(), left: state().left }).toEqual({
      view: { name: 'refused', reason: 'unanswered' },
      left: undefined,
    })
  })

  it.each([
    ['refused by the server', { ok: false, reason: 'paused' }],
    ['with no answer in the end', new Error('fetch failed')],
  ] as const)(
    'a gift %s after its ask left: the next press goes under its request',
    async (_name, end) => {
      const r = await asking()
      if (end instanceof Error) {
        r.gg.fn.mockImplementation(async () => {
          throw end
        })
        r.gg.calls[0]!.reject(end)
        await past(GRANT_LAST_ANSWER_MS)
      } else r.gg.calls[0]!.resolve(end as GiftResult)
      for (let i = 0; i < 4; i++) await flush()
      expect(state()).toEqual({
        bar: 'refused',
        first: undefined,
        left: r.ask(0).tip.requestId,
      })
    }
  )

  it.each([
    [
      'the server refuses the ask for good',
      () => new NewcomerError('accounts-paused'),
      false,
    ],
    [
      'this browser can no longer keep the key, after an ask that left',
      () => new NewcomerError('failed', 'device'),
      true,
    ],
  ])(
    '%s: the bar hears of the end with the request already kept',
    async (_name, error, second) => {
      const r = await asking()
      const atEnd: (string | undefined)[] = []
      const stop = firstTip.subscribe(() => {
        if (firstTip.get().phase === 'refused') atEnd.push(state().left)
      })
      if (second) {
        r.gg.calls[0]!.resolve({ ok: 'pending' })
        await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS + 100)
      }
      r.gg.calls[second ? 1 : 0]!.reject(error())
      for (let i = 0; i < 4; i++) await flush()
      stop()
      expect(atEnd).toEqual([r.ask(0).tip.requestId])
    }
  )

  it('the run is ended from outside while its ask is with the server: the request is kept', async () => {
    const r = await asking()
    r.flow.stop()
    r.gg.calls[0]!.resolve({ ok: 'pending' })
    for (let i = 0; i < 6; i++) await flush()
    expect(state().left).toBe(r.ask(0).tip.requestId)
  })

  it.each([
    ['its run ends', false],
    ['the run is ended from outside', true],
  ])(
    'a hold of the same tip was let go as %s: no press goes under its request',
    async (_name, outside) => {
      const gg = manual<GiftResult>()
      const releaseHeld = vi.fn(async () => 'released' as const)
      const r = rig({
        grantGift: gg.fn,
        releaseHeld,
        holdFirstTip: vi.fn(async (input) => {
          const { requestId } = input.tip
          const held = { requestId, endsAt: 0 }
          input.onHold?.(held)
          return { ...held, holdId: 'h1', writer: 'GWRITER', leafHash: 'aa' }
        }),
      })
      r.flow.open(one, { payTo: 'GWRITER' })
      await flush()
      r.flow.create()
      for (let i = 0; i < 4; i++) await flush()
      ;(gg.fn.mock.calls[0]![0] as Ask).sent()
      if (outside) r.flow.stop()
      gg.calls[0]!.resolve({ ok: false, reason: 'paused' })
      for (let i = 0; i < 6; i++) await flush()
      expect({
        released: releaseHeld.mock.calls.length,
        left: state().left,
      }).toEqual({ released: 1, left: undefined })
    }
  )

  it('signed out while it waits: nothing is kept in this browser', async () => {
    const r = await asking()
    tokenNames(null)
    r.flow.stop()
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    for (let i = 0; i < 4; i++) await flush()
    tokenNames(session)
    expect(state().left).toBeUndefined()
  })
})

describe('the gift came, and the answer to its ask did not', () => {
  type Ask = {
    tip: { requestId: string }
    devicePublicKey: string
    sent: () => void
    waiting: () => void
  }
  const prepared = { prepareId: 'p1' } as never
  const session = 'acct|s1'
  const line = { articleId: 'a1', amountCents: 100, highlight: one.passage! }
  const flushAll = async () => {
    for (let i = 0; i < 8; i++) await flush()
  }
  beforeEach(() => {
    tokenNames(session)
  })
  afterEach(() => {
    leftTips.clear()
    tokenNames(null)
  })
  /** The reader's balance as the page reads it: `gift()` puts the practice
   * money there. */
  const balance = () => {
    let has = false
    const told = new Set<() => void>()
    return {
      gift: () => {
        has = true
        for (const go of [...told]) go()
      },
      watching: () => told.size,
      grantWatch: () => ({
        mark: () => {},
        close: () => told.clear(),
        changed: () => new Promise<void>(() => {}),
        funded: (signal: AbortSignal) =>
          new Promise<void>((resolve) => {
            if (has) return resolve()
            told.add(resolve)
            signal.addEventListener('abort', () => told.delete(resolve))
          }),
      }),
    }
  }
  /** Pressed, and its gift's ask is with the server: it left at once, and
   * the test answers it by hand. */
  async function asking(
    opts: Parameters<typeof rig>[1] = {},
    over: Partial<NewcomerServices> = {}
  ) {
    const gg = manual<GiftResult>()
    const money = balance()
    const r = rig(
      { grantGift: gg.fn, grantWatch: money.grantWatch, ...over } as never,
      opts
    )
    const at = Date.now()
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flushAll()
    const ask = (n: number) => gg.fn.mock.calls[n]![0] as Ask
    /** When each ask left, in whole seconds from the press. */
    const left: number[] = []
    const note = (n: number) => {
      ask(n).sent()
      left[n] = Math.round((Date.now() - at) / 1_000)
    }
    note(0)
    /** The time goes on, and every new ask leaves. */
    const later = async (ms: number) => {
      const step = 500
      for (let t = 0; t < ms; t += step) {
        await vi.advanceTimersByTimeAsync(Math.min(step, ms - t))
        await flush()
        for (let n = left.length; n < gg.fn.mock.calls.length; n++) note(n)
      }
    }
    const asks = () => gg.fn.mock.calls.length
    return { ...r, gg, money, ask, left, later, asks }
  }
  const state = () => {
    const bar = firstTip.get()
    return {
      bar: bar.phase,
      first: bar.phase === 'ready' ? bar.first?.requestId : undefined,
      prepared: bar.phase === 'ready' ? bar.first?.prepared : undefined,
    }
  }
  /** A while after the tip was handed over, and before the bar's own limit
   * on a tip nobody takes. */
  const AFTER_MS = READY_WAIT_MS - 10_000
  /** How often the bar was told to send. */
  const readies = () => phases.filter((p) => p === 'ready').length

  it('five seconds later the same is asked once more, and its answer sends the tip', async () => {
    const r = await asking()
    await r.later(3_000)
    r.money.gift()
    await r.later(GIFT_ANSWER_MS - 1_000)
    const before = r.asks()
    await r.later(1_500)
    expect({
      before,
      after: r.asks(),
      sameTip: r.ask(1).tip.requestId === r.ask(0).tip.requestId,
      sameKey: r.ask(1).devicePublicKey === r.ask(0).devicePublicKey,
      bar: state().bar,
    }).toEqual({
      before: 1,
      after: 2,
      sameTip: true,
      sameKey: true,
      bar: 'opening',
    })
    r.gg.calls[1]!.resolve({ ok: true, prepared })
    await flushAll()
    expect(state()).toEqual({
      bar: 'ready',
      first: r.ask(0).tip.requestId,
      prepared,
    })
    // The first answer comes after all: nothing more happens.
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await r.later(AFTER_MS)
    expect({ asks: r.asks(), readies: readies() }).toEqual({
      asks: 2,
      readies: 1,
    })
  })

  it('the first answer comes while the second ask is out: it is taken, once', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(GIFT_ANSWER_MS + 1_000)
    expect(r.asks()).toBe(2)
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await flushAll()
    const first = state()
    r.gg.calls[1]!.resolve({ ok: true })
    await r.later(AFTER_MS)
    expect({ first, end: state(), readies: readies() }).toEqual({
      first: { bar: 'ready', first: r.ask(0).tip.requestId, prepared },
      end: { bar: 'ready', first: r.ask(0).tip.requestId, prepared },
      readies: 1,
    })
  })

  it('both answers in the same moment: one tip', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(GIFT_ANSWER_MS + 1_000)
    r.gg.calls[1]!.resolve({ ok: true, prepared })
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await flushAll()
    await r.later(AFTER_MS)
    expect({ ...state(), asks: r.asks(), readies: readies() }).toEqual({
      bar: 'ready',
      first: r.ask(0).tip.requestId,
      prepared,
      asks: 2,
      readies: 1,
    })
  })

  it('the first answer comes in the moment the second ask would leave: none leaves for nothing', async () => {
    const r = await asking()
    r.money.gift()
    await vi.advanceTimersByTimeAsync(GIFT_ANSWER_MS - 1)
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await vi.advanceTimersByTimeAsync(2)
    await flushAll()
    expect({ asks: r.asks(), bar: state().bar }).toEqual({
      asks: 1,
      bar: 'ready',
    })
  })

  it('answered within five seconds: asked once, as always', async () => {
    const r = await asking()
    await r.later(2_000)
    r.money.gift()
    await r.later(4_000)
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await flushAll()
    await r.later(AFTER_MS)
    expect({ ...state(), asks: r.asks(), readies: readies() }).toEqual({
      bar: 'ready',
      first: r.ask(0).tip.requestId,
      prepared,
      asks: 1,
      readies: 1,
    })
  })

  it('no gift here: no ask beside the first, however long its answer takes', async () => {
    const r = await asking()
    await r.later(GRANT_ASK_LIMIT_MS + GRANT_LAST_ANSWER_MS + 5_000)
    expect({ asks: r.asks(), view: r.flow.get() }).toEqual({
      asks: 1,
      view: { name: 'refused', reason: 'unanswered' },
    })
  })

  it('no answer to any ask: each one waits twice as long, and the press ends as before', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(GRANT_ASK_LIMIT_MS + GRANT_LAST_ANSWER_MS + 5_000)
    expect({
      left: r.left,
      ids: new Set(r.left.map((_, n) => r.ask(n).tip.requestId)).size,
      view: r.flow.get(),
      kept: leftTips.find(session, line)?.requestId === r.ask(0).tip.requestId,
      readies: readies(),
    }).toEqual({
      left: [0, 5, 15, 35, 75],
      ids: 1,
      view: { name: 'refused', reason: 'unanswered' },
      kept: true,
      readies: 0,
    })
    // Nothing leaves after that end without a press.
    await r.later(10 * 60_000)
    expect(r.asks()).toBe(5)
  })

  it('the gift comes just before the two minutes end: its answer has its half minute, as before', async () => {
    const r = await asking()
    await r.later(GRANT_ASK_LIMIT_MS - 2_000)
    r.money.gift()
    await r.later(GIFT_ANSWER_MS + 5_000)
    const past = { asks: r.asks(), bar: state().bar }
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await flushAll()
    expect({ past, end: state().bar }).toEqual({
      past: { asks: 1, bar: 'opening' },
      end: 'ready',
    })
  })

  it('an ask that was answered brings no other forward: the next leaves at its own time', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(4_000)
    r.gg.calls[0]!.resolve({ ok: 'pending' })
    await r.later(PENDING_RETRY_MS + 500)
    expect(r.asks()).toBe(2)
    r.gg.calls[1]!.resolve({ ok: 'pending' })
    await r.later(PENDING_RETRY_MS - 1_000)
    const before = r.asks()
    await r.later(1_500)
    expect({ before, after: r.asks() }).toEqual({ before: 2, after: 3 })
  })

  it('word of the gift for an ask that is over changes nothing', async () => {
    let say = () => {}
    const word = new Promise<void>((resolve) => (say = resolve))
    const r = await asking({}, {
      grantWatch: () => ({
        mark: () => {},
        close: () => {},
        changed: () => new Promise<void>(() => {}),
        funded: vi
          .fn(() => new Promise<void>(() => {}))
          .mockReturnValueOnce(word),
      }),
    } as never)
    r.gg.calls[0]!.resolve({ ok: 'pending' })
    await flushAll()
    say()
    await r.later(PENDING_RETRY_MS + 500)
    expect(r.asks()).toBe(2)
    await r.later(4_000)
    r.gg.calls[1]!.resolve({ ok: 'pending' })
    await r.later(PENDING_RETRY_MS - 1_000)
    expect(r.asks()).toBe(2)
  })

  it('the server said to wait: no answer is missing, so nothing is asked beside it', async () => {
    const r = await asking()
    r.ask(0).waiting()
    r.money.gift()
    await r.later(60_000)
    expect(r.asks()).toBe(1)
  })

  it('an ask that has not left this browser is not asked beside', async () => {
    const gg = manual<GiftResult>()
    const money = balance()
    const r = rig({
      grantGift: gg.fn,
      grantWatch: money.grantWatch,
    } as never)
    money.gift()
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flushAll()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gg.fn.mock.calls.length).toBe(1)
  })

  it('refused by the second ask: the end is said, and a late yes does not send', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(GIFT_ANSWER_MS + 1_000)
    r.gg.calls[1]!.resolve({ ok: false, reason: 'paused' })
    await flushAll()
    const end = state().bar
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await r.later(60_000)
    expect({
      end,
      after: state().bar,
      asks: r.asks(),
      readies: readies(),
      // The next press goes under the same request: one tip on the server.
      kept: leftTips.find(session, line)?.requestId === r.ask(0).tip.requestId,
    }).toEqual({
      end: 'refused',
      after: 'refused',
      asks: 2,
      readies: 0,
      kept: true,
    })
  })

  it('the second ask fails at once: the wait goes on, and the first answer still sends the tip', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(GIFT_ANSWER_MS + 100)
    r.gg.calls[1]!.reject(new Error('fetch failed'))
    await flushAll()
    const during = state().bar
    // It is taken as it comes, not at the next ask.
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await flushAll()
    const atOnce = state().bar
    const asks = r.asks()
    await r.later(AFTER_MS)
    expect({
      during,
      atOnce,
      ...state(),
      asks,
      later: r.asks(),
      readies: readies(),
    }).toEqual({
      during: 'opening',
      atOnce: 'ready',
      bar: 'ready',
      first: r.ask(0).tip.requestId,
      prepared,
      asks: 2,
      later: 2,
      readies: 1,
    })
  })

  it('the run is ended in those five seconds: nothing more is asked, and the watch is let go', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    r.flow.stop()
    await r.later(120_000)
    expect({ asks: r.asks(), readies: readies() }).toEqual({
      asks: 1,
      readies: 0,
    })
  })

  it.each([
    ['another reader signed in', 'someone-else'],
    ['signed out', null],
  ])(
    '%s in those five seconds: nothing is asked for the reader before',
    async (_name, next) => {
      let who: string | null = 'acct'
      const r = await asking({ sessionUser: () => who })
      r.money.gift()
      await r.later(2_000)
      who = next
      await r.later(60_000)
      expect({ asks: r.asks(), readies: readies() }).toEqual({
        asks: 1,
        readies: 0,
      })
    }
  )

  it('the phone slept through the wait: on waking the press has ended unsent, and the same request is kept for the next', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    // Asleep: the clock goes on, and no timer runs. Its request is lost.
    vi.setSystemTime(Date.now() + 10 * 60_000)
    r.gg.calls[0]!.reject(new Error('The network connection was lost.'))
    await flushAll()
    await r.later(GRANT_LAST_ANSWER_MS + 5_000)
    expect({
      asks: r.asks(),
      view: r.flow.get(),
      readies: readies(),
      kept: leftTips.find(session, line)?.requestId === r.ask(0).tip.requestId,
    }).toEqual({
      asks: 1,
      view: { name: 'refused', reason: 'unanswered' },
      readies: 0,
      kept: true,
    })
  })

  it('the phone slept for a few seconds: the second ask leaves on waking, and one tip is sent', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    vi.setSystemTime(Date.now() + 40_000)
    await r.later(4_000)
    expect(r.asks()).toBe(2)
    r.gg.calls[1]!.resolve({ ok: true, prepared })
    await flushAll()
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await r.later(AFTER_MS)
    expect({ ...state(), asks: r.asks(), readies: readies() }).toEqual({
      bar: 'ready',
      first: r.ask(0).tip.requestId,
      prepared,
      asks: 2,
      readies: 1,
    })
  })

  /** The phone sleeps: the clock goes on, and no timer runs. */
  const sleeps = (ms: number) => vi.setSystemTime(Date.now() + ms)
  const lost = () => new Error('Connection lost while action was in flight')
  const MINUTES = 60_000

  it.each([
    ['its request was lost', true],
    ['its request still looks open', false],
  ])(
    'the phone slept for three minutes, %s: asked once more on waking, and that answer sends the tip',
    async (_name, gone) => {
      const r = await asking()
      r.money.gift()
      await r.later(2_000)
      sleeps(3 * MINUTES)
      if (gone) r.gg.calls[0]!.reject(lost())
      await r.later(1_000)
      const woken = { asks: r.asks(), bar: state().bar }
      // The connection takes a while to come back.
      await r.later(20_000)
      r.gg.calls[1]!.resolve({ ok: true, prepared })
      await r.later(AFTER_MS)
      expect({
        woken,
        ...state(),
        asks: r.asks(),
        sameKey: r.ask(1).devicePublicKey === r.ask(0).devicePublicKey,
        readies: readies(),
        refused: phases.includes('refused'),
      }).toEqual({
        woken: { asks: 2, bar: 'opening' },
        bar: 'ready',
        first: r.ask(0).tip.requestId,
        prepared,
        asks: 2,
        sameKey: true,
        readies: 1,
        refused: false,
      })
    }
  )

  const yes: GiftResult = { ok: true, prepared }
  it.each<[string, [number, GiftResult | null][], 'ready' | 'refused', number]>(
    [
      [
        'the first, then the second',
        [
          [0, yes],
          [1, yes],
        ],
        'ready',
        2,
      ],
      [
        'the second, then the first',
        [
          [1, yes],
          [0, yes],
        ],
        'ready',
        2,
      ],
      [
        'the first fails, then the second',
        [
          [0, null],
          [1, yes],
        ],
        'ready',
        2,
      ],
      [
        'the second, then the first fails',
        [
          [1, yes],
          [0, null],
        ],
        'ready',
        2,
      ],
      [
        'the second fails, then the first',
        [
          [1, null],
          [0, yes],
        ],
        'ready',
        2,
      ],
      [
        'the first, then the second fails',
        [
          [0, yes],
          [1, null],
        ],
        'ready',
        2,
      ],
      [
        'the first fails, then the second fails',
        [
          [0, null],
          [1, null],
        ],
        'refused',
        3,
      ],
      [
        'the second fails, then the first fails',
        [
          [1, null],
          [0, null],
        ],
        'refused',
        3,
      ],
    ]
  )(
    'both answers after a sleep of three minutes, %s: one end, said once',
    async (_name, answers, end, asked) => {
      const r = await asking()
      r.money.gift()
      await r.later(2_000)
      sleeps(3 * MINUTES)
      await r.later(1_000)
      const asks = r.asks()
      for (const [n, answer] of answers) {
        if (answer) r.gg.calls[n]!.resolve(answer)
        else r.gg.calls[n]!.reject(lost())
        await r.later(500)
      }
      await r.later(end === 'ready' ? AFTER_MS : GRANT_LAST_ANSWER_MS)
      expect({
        asks,
        later: r.asks(),
        bar: state().bar,
        // Each end the bar was told, in turn.
        ends: phases.filter((p) => p === 'ready' || p === 'refused'),
      }).toEqual({ asks: 2, later: asked, bar: end, ends: [end] })
    }
  )

  it('no answer to the ask of a waking: half a minute, then the end is said, and nothing leaves after it', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    sleeps(3 * MINUTES)
    await r.later(1_000 + GRANT_LAST_ANSWER_MS - 1_000)
    const before = state().bar
    await r.later(2_000)
    const said = { asks: r.asks(), view: r.flow.get() }
    // The phone sleeps again, and wakes while the press is still young.
    sleeps(10_000)
    await r.later(60_000)
    expect({
      before,
      said,
      asks: r.asks(),
      readies: readies(),
      kept: leftTips.find(session, line)?.requestId === r.ask(0).tip.requestId,
    }).toEqual({
      before: 'opening',
      said: { asks: 2, view: { name: 'refused', reason: 'unanswered' } },
      asks: 2,
      readies: 0,
      kept: true,
    })
  })

  it.each([
    ['a second under four minutes old: asked', FIRST_TIP_FOR_MS - 3_000, 2],
    ['four minutes old: not asked', FIRST_TIP_FOR_MS - 2_000, 1],
  ])('the press on waking is %s', async (_name, slept, asks) => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    // `performance.now()` stands still in this sleep, as on a phone.
    sleeps(slept)
    r.gg.calls[0]!.reject(lost())
    await flushAll()
    expect({ asks: r.asks(), bar: state().bar }).toEqual({
      asks,
      bar: asks === 2 ? 'opening' : 'refused',
    })
  })

  it('a clock that was set back tells no age: nothing is asked on waking', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    sleeps(-1 * MINUTES)
    await r.later(1_000)
    sleeps(3.5 * MINUTES)
    r.gg.calls[0]!.reject(lost())
    await r.later(GRANT_LAST_ANSWER_MS + 2_000)
    expect({ asks: r.asks(), bar: state().bar }).toEqual({
      asks: 1,
      bar: 'refused',
    })
  })

  it.each([
    ['another reader signed in', 'someone-else'],
    ['signed out', null],
  ])(
    '%s while the phone slept: nothing is asked for the reader before',
    async (_name, next) => {
      let who: string | null = 'acct'
      const r = await asking({ sessionUser: () => who })
      r.money.gift()
      await r.later(2_000)
      who = next
      sleeps(3 * MINUTES)
      await r.later(60_000)
      expect({ asks: r.asks(), readies: readies() }).toEqual({
        asks: 1,
        readies: 0,
      })
    }
  )

  it('gone to another page of the app while the phone slept: asked on waking, no bar takes the tip, and it is said not sent', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    // The sheet and the bar are gone, and nothing stops the run.
    r.flow.dismiss()
    r.flow.disarm()
    sleeps(3 * MINUTES)
    await r.later(1_000)
    expect(r.asks()).toBe(2)
    r.gg.calls[1]!.resolve({ ok: true, prepared })
    await flushAll()
    expect(state().bar).toBe('ready')
    await r.later(READY_WAIT_MS + 1_000)
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
  })

  it('stopped while it waits: the clock is looked at no more', async () => {
    const r = await asking()
    const timer = vi.spyOn(globalThis, 'setTimeout')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(timer).toHaveBeenCalledTimes(3)
    r.flow.stop()
    await flushAll()
    timer.mockClear()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(timer).not.toHaveBeenCalled()
  })

  it('an ask past the two minutes is out, and the phone wakes again: none beside it', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    sleeps(130_000)
    r.gg.calls[0]!.reject(lost())
    await r.later(500)
    r.gg.calls[1]!.reject(lost())
    await r.later(PENDING_RETRY_MS + 500)
    const out = r.asks()
    sleeps(6_000)
    await r.later(2_000)
    expect({ out, asks: r.asks() }).toEqual({ out: 3, asks: 3 })
  })

  it('stopped while the phone slept, as at a sign-out: nothing is asked', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    sleeps(1 * MINUTES)
    r.flow.stop()
    sleeps(2 * MINUTES)
    await r.later(60_000)
    expect({ asks: r.asks(), readies: readies() }).toEqual({
      asks: 1,
      readies: 0,
    })
  })

  it('a phone that sleeps and wakes again and again: never two of its asks at once, and none past four minutes', async () => {
    const r = await asking()
    r.money.gift()
    const pressed = Date.now()
    for (let n = 0; n < 40; n++) {
      await r.later(1_000)
      sleeps(9_000)
    }
    await r.later(60_000)
    // Whole seconds from the press. The first is the press itself.
    const wakings = r.left.slice(1)
    const apart = wakings.slice(1).map((at, n) => at - wakings[n]!)
    expect({
      asked: wakings.length > 3,
      apart: apart.every((s) => s * 1_000 >= GRANT_LAST_ANSWER_MS),
      last: Math.max(...wakings) * 1_000 < FIRST_TIP_FOR_MS,
      end: r.flow.get(),
      readies: readies(),
      over: Date.now() - pressed > FIRST_TIP_FOR_MS,
    }).toEqual({
      asked: true,
      apart: true,
      last: true,
      end: { name: 'refused', reason: 'unanswered' },
      readies: 0,
      over: true,
    })
  })

  it('awake again ten seconds before the four minutes end: the wait ends with them', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    sleeps(FIRST_TIP_FOR_MS - 12_000)
    await r.later(8_000)
    const before = { asks: r.asks(), bar: state().bar }
    await r.later(4_000)
    expect({ before, asks: r.asks(), bar: state().bar }).toEqual({
      before: { asks: 2, bar: 'opening' },
      asks: 2,
      bar: 'refused',
    })
  })

  // The server says "wait" shortly before the wait ends, and the next ask
  // would leave after it, with nobody waiting for its answer.
  it.each([
    ['a second before the four minutes end', FIRST_TIP_FOR_MS - 12_000, 9_000],
    [
      'a second before the half minute of a waking ends',
      2 * MINUTES,
      GRANT_LAST_ANSWER_MS - 500,
    ],
  ])(
    '"wait" comes %s: the end is said, and no other ask leaves',
    async (_name, slept, answeredAfter) => {
      const r = await asking()
      r.money.gift()
      await r.later(2_000)
      sleeps(slept)
      r.gg.calls[0]!.reject(lost())
      await r.later(answeredAfter)
      r.gg.calls[1]!.resolve({ ok: 'pending' })
      await flushAll()
      const before = { asks: r.asks(), bar: state().bar }
      await r.later(60_000)
      expect({
        before,
        asks: r.asks(),
        view: r.flow.get(),
        readies: readies(),
        kept:
          leftTips.find(session, line)?.requestId === r.ask(0).tip.requestId,
      }).toEqual({
        before: { asks: 2, bar: 'opening' },
        asks: 2,
        view: { name: 'refused', reason: 'unanswered' },
        readies: 0,
        kept: true,
      })
    }
  )

  // The half minute of a waking ends inside the pause after "wait", and the
  // ask from before the sleep is answered there.
  it.each<[string, GiftResult, object]>([
    [
      'yes: the tip is sent',
      { ok: true, prepared },
      { bar: 'ready', view: { name: 'away' }, readies: 1 },
    ],
    [
      'no: its own reason is said',
      { ok: false, reason: 'had-today' },
      {
        bar: 'refused',
        view: { name: 'refused', reason: 'had-today' },
        readies: 0,
      },
    ],
  ])(
    'the first ask answers in the pause after the half minute, %s',
    async (_name, answer, end) => {
      const r = await asking()
      r.money.gift()
      await r.later(2_000)
      sleeps(2 * MINUTES)
      await r.later(1_000)
      await r.later(GRANT_LAST_ANSWER_MS - 1_500)
      r.gg.calls[1]!.resolve({ ok: 'pending' })
      await flushAll()
      await r.later(2_500)
      expect(state().bar).toBe('opening')
      r.gg.calls[0]!.resolve(answer)
      await flushAll()
      expect({
        bar: state().bar,
        view: r.flow.get(),
        readies: readies(),
        asks: r.asks(),
      }).toEqual({ ...end, asks: 2 })
    }
  )

  it('"yes" to an ask from before a sleep of ten minutes in the pause: too late for its tip, and the end is said', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    sleeps(2 * MINUTES)
    await r.later(1_000)
    r.gg.calls[1]!.resolve({ ok: 'pending' })
    await flushAll()
    sleeps(10 * MINUTES)
    r.gg.calls[0]!.resolve({ ok: true, prepared })
    await flushAll()
    expect({ view: r.flow.get(), readies: readies(), asks: r.asks() }).toEqual({
      view: { name: 'refused', reason: 'unanswered' },
      readies: 0,
      asks: 2,
    })
  })

  // The answer waited for the phone: the page hears it as it wakes, and its
  // request was never lost.
  it.each([
    [
      'a second under four minutes old: the tip is sent',
      FIRST_TIP_FOR_MS - 3_000,
      { phase: 'ready' },
      1,
    ],
    [
      'four minutes old: not sent, and said so',
      FIRST_TIP_FOR_MS - 2_000,
      { phase: 'refused', notSent: true, unconfirmed: true },
      0,
    ],
  ])(
    'the gift is confirmed on waking, and the press is %s',
    async (_name, slept, end, sent) => {
      const r = await asking()
      await r.later(2_000)
      sleeps(slept)
      r.gg.calls[0]!.resolve({ ok: true, prepared })
      await flushAll()
      expect(firstTip.get()).toMatchObject(end)
      await r.later(60_000)
      expect({ readies: readies(), asks: r.asks() }).toEqual({
        readies: sent,
        asks: 1,
      })
    }
  )

  it('a new press long after the first one, under the same request: its age is its own, and its tip is sent', async () => {
    const r = await asking()
    r.gg.calls[0]!.resolve({ ok: false, reason: 'paused' })
    await flushAll()
    await r.later(6 * MINUTES)
    r.flow.retry()
    await flushAll()
    expect(r.asks()).toBe(2)
    r.gg.calls[1]!.resolve({ ok: true, prepared })
    await flushAll()
    expect({
      ...state(),
      sameTip: r.ask(1).tip.requestId === r.ask(0).tip.requestId,
    }).toMatchObject({ bar: 'ready', sameTip: true })
  })

  it('the phone slept for ten minutes in the pause between two asks: the end is said, and nothing is asked', async () => {
    const r = await asking()
    await r.later(5_000)
    r.gg.calls[0]!.resolve({ ok: 'pending' })
    await r.later(1_000)
    sleeps(10 * MINUTES)
    await r.later(60_000)
    expect({
      asks: r.asks(),
      view: r.flow.get(),
      readies: readies(),
      kept: leftTips.find(session, line)?.requestId === r.ask(0).tip.requestId,
    }).toEqual({
      asks: 1,
      view: { name: 'refused', reason: 'unanswered' },
      readies: 0,
      kept: true,
    })
  })

  it('the same, and the server last said that the account did not open: that is said, and noted once', async () => {
    const noted = vi.spyOn(firstTipWriter, 'accountOpened')
    try {
      const r = await asking()
      await r.later(5_000)
      noted.mockClear()
      r.gg.calls[0]!.resolve({ ok: 'pending', account: 'not-open' })
      await r.later(1_000)
      sleeps(10 * MINUTES)
      await r.later(60_000)
      expect({
        asks: r.asks(),
        view: r.flow.get(),
        readies: readies(),
        shut: noted.mock.calls.map((call) => call[3]),
      }).toEqual({
        asks: 1,
        view: { name: 'refused', reason: 'not-open' },
        readies: 0,
        shut: [true],
      })
    } finally {
      noted.mockRestore()
    }
  })

  it('the phone slept again in the pause after a waking, and the press is still young: asked on this waking too', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    sleeps(2 * MINUTES)
    r.gg.calls[0]!.reject(lost())
    await r.later(GRANT_LAST_ANSWER_MS - 1_000)
    r.gg.calls[1]!.resolve({ ok: 'pending' })
    await flushAll()
    sleeps(20_000)
    await r.later(1_000)
    const asks = r.asks()
    r.gg.calls[2]!.resolve({ ok: true, prepared })
    await flushAll()
    expect({ asks, bar: state().bar }).toEqual({ asks: 3, bar: 'ready' })
  })

  it('a new press under a request five minutes old: "wait" is asked again as for any press', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(GRANT_ASK_LIMIT_MS + GRANT_LAST_ANSWER_MS + 1_000)
    sleeps(2.5 * MINUTES)
    const before = r.asks()
    r.flow.retry()
    await r.later(1_000)
    const again = r.asks()
    r.gg.calls[again - 1]!.resolve({ ok: 'pending' })
    await r.later(PENDING_RETRY_MS + 1_000)
    const asks = r.asks()
    r.gg.calls[asks - 1]!.resolve({ ok: true, prepared })
    await flushAll()
    expect({
      again: again - before,
      asks: asks - before,
      same: r.ask(asks - 1).tip.requestId === r.ask(0).tip.requestId,
      bar: state().bar,
    }).toEqual({ again: 1, asks: 2, same: true, bar: 'ready' })
  })

  it('"wait" a second before the usual limit: asked once more, and that answer sends the tip', async () => {
    const r = await asking()
    await r.later(GRANT_ASK_LIMIT_MS - 1_000)
    r.gg.calls[0]!.resolve({ ok: 'pending' })
    await r.later(PENDING_SLOW_RETRY_MS + 1_000)
    const asks = r.asks()
    r.gg.calls[1]!.resolve({ ok: true, prepared })
    await flushAll()
    expect({ asks, bar: state().bar, readies: readies() }).toEqual({
      asks: 2,
      bar: 'ready',
      readies: 1,
    })
  })

  it('the ask of a waking fails at once (no connection yet): asked again three seconds later', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(2_000)
    sleeps(3 * MINUTES)
    r.gg.calls[0]!.reject(lost())
    await r.later(500)
    r.gg.calls[1]!.reject(lost())
    await r.later(PENDING_RETRY_MS + 500)
    const asks = r.asks()
    r.gg.calls[2]!.resolve({ ok: true, prepared })
    await flushAll()
    expect({ asks, bar: state().bar }).toEqual({ asks: 3, bar: 'ready' })
  })

  it('the phone slept in the pause between two asks: asked on waking, not at the end of the pause', async () => {
    const r = await asking()
    await r.later(40_000)
    r.gg.calls[0]!.resolve({ ok: 'pending' })
    await r.later(1_000)
    const before = r.asks()
    sleeps(20_000)
    await r.later(1_000)
    expect({ before, after: r.asks() }).toEqual({ before: 1, after: 2 })
  })

  it('a request that never left this browser is not asked beside on waking', async () => {
    const gg = manual<GiftResult>()
    const r = rig({
      grantGift: gg.fn,
      grantWatch: balance().grantWatch,
    } as never)
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flushAll()
    sleeps(30_000)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(gg.fn.mock.calls.length).toBe(1)
  })

  it('a second press of the same tip counts from the first: its request is the older one', async () => {
    const r = await asking()
    r.money.gift()
    await r.later(GRANT_ASK_LIMIT_MS + GRANT_LAST_ANSWER_MS + 1_000)
    const pressed = r.asks()
    r.flow.retry()
    await r.later(1_000)
    const again = r.asks()
    // This press is a little over two minutes old on waking, its request
    // nearly five.
    sleeps(GRANT_ASK_LIMIT_MS + 5_000)
    r.gg.calls[again - 1]!.reject(lost())
    await r.later(1_000)
    expect({
      again: again - pressed,
      asks: r.asks() - pressed,
      bar: state().bar,
    }).toEqual({ again: 1, asks: 1, bar: 'refused' })
  })

  it('the phone slept while the account was opened: its first ask has its half minute, not a moment', async () => {
    const opens = manual<OpenedAccount>()
    const gg = manual<GiftResult>()
    const r = rig({
      openAccount: opens.fn,
      grantGift: gg.fn,
      grantWatch: balance().grantWatch,
    } as never)
    r.flow.open(one)
    await flush()
    r.flow.create()
    await vi.advanceTimersByTimeAsync(1_000)
    sleeps(3 * MINUTES)
    opens.calls[0]!.resolve({ account: 'acct', user: 'acct' })
    await flushAll()
    // The ask reads this phone's key before it leaves.
    await vi.advanceTimersByTimeAsync(200)
    ;(gg.fn.mock.calls[0]![0] as { sent: () => void }).sent()
    await vi.advanceTimersByTimeAsync(20_000)
    const during = { asks: gg.fn.mock.calls.length, bar: state().bar }
    gg.calls[0]!.resolve({ ok: true, prepared })
    await flushAll()
    expect({ during, end: state().bar }).toEqual({
      during: { asks: 1, bar: 'opening' },
      end: 'ready',
    })
  })

  it('a second tab of the same reader asks nothing while the first tab waits', async () => {
    const storage = memory()
    const r = await asking({ storage, tab: 'tab-a' })
    const gg = manual<GiftResult>()
    const other = rig(
      { grantGift: gg.fn, grantWatch: r.money.grantWatch } as never,
      { storage, tab: 'tab-b' }
    )
    r.money.gift()
    await r.later(2_000)
    other.flow.open(one)
    await flush()
    other.flow.create()
    await flushAll()
    await r.later(GIFT_ANSWER_MS)
    expect({ here: r.asks(), there: gg.fn.mock.calls.length }).toEqual({
      here: 2,
      there: 0,
    })
  })

  it('one watch for the whole wait: no listener is left behind by an ask that was given up', async () => {
    const r = await asking()
    await r.later(1_000)
    const waiting = r.money.watching()
    r.money.gift()
    await r.later(40_000)
    r.gg.calls[r.asks() - 1]!.resolve({ ok: true, prepared })
    await flushAll()
    expect({ waiting, after: r.money.watching() }).toEqual({
      waiting: 1,
      after: 0,
    })
  })

  it('no gift yet, and each ask answered: one listener, however often it is asked', async () => {
    const r = await asking()
    for (let n = 0; n < 4; n++) {
      r.gg.calls[n]!.resolve({ ok: 'pending' })
      await r.later(PENDING_RETRY_MS + 500)
    }
    expect({ asks: r.asks(), watching: r.money.watching() }).toEqual({
      asks: 5,
      watching: 1,
    })
  })
})

describe('a first tip Quilltip holds', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  })
  const HELD = {
    holdId: 'h1',
    requestId: 'req',
    endsAt: 0,
    writer: 'GWRITER',
    leafHash: 'aa',
  }
  /** A press to its end, with these services. */
  const press = async (over: Partial<NewcomerServices>) => {
    const r = rig(over)
    r.flow.open(one, { payTo: 'GWRITER' })
    await flush()
    r.flow.create()
    for (let i = 0; i < 6; i++) await flush()
    return r
  }
  const readyFirst = () => {
    const s = firstTip.get()
    return s.phase === 'ready' ? s.first : undefined
  }

  it('asked for beside the gift, with the press’s price and payee', async () => {
    const holdFirstTip = vi.fn(async (_input: unknown) => HELD)
    const r = await press({
      holdFirstTip,
      grantGift: vi.fn(async () => ({ ok: true, hold: 'accepted' }) as const),
    })
    expect(holdFirstTip).toHaveBeenCalledTimes(1)
    const asked = holdFirstTip.mock.calls[0]![0] as unknown as {
      tip: { requestId: string }
      devicePublicKey: string
      payTo: string
      priceUsd: Promise<number>
    }
    const grantAsk = r.services.grantGift.mock.calls[0]![0] as {
      tip: { requestId: string }
    }
    expect({
      sameTip: asked.tip.requestId === grantAsk.tip.requestId,
      device: asked.devicePublicKey,
      payTo: asked.payTo,
      price: await asked.priceUsd,
    }).toEqual({
      sameTip: true,
      device: 'dev-1',
      payTo: 'GWRITER',
      price: 0.12,
    })
  })

  it('its press is written in the reload record with the hold’s end on this page’s clock, so a reload reads the hold first', async () => {
    const noted = vi.spyOn(firstTipWriter, 'heldTip')
    const r = await press({
      holdFirstTip: vi.fn(async () => ({ ...HELD, endsAt: 123_456 })),
      grantGift: vi.fn(async () => ({ ok: true, hold: 'accepted' }) as const),
    })
    void r
    expect(noted).toHaveBeenCalledTimes(1)
    expect(noted.mock.calls[0]![1]).toEqual({
      requestId: 'req',
      endsAt: 123_456,
    })
    noted.mockRestore()
  })

  it('written in the reload record when the hold answers, before its signature’s answer: a reload while the sign is on its way reads the hold', async () => {
    const noted = vi.spyOn(firstTipWriter, 'heldTip')
    let atTold: unknown[] = []
    await press({
      holdFirstTip: vi.fn(async (input) => {
        input.onHold?.({ requestId: 'req', endsAt: 222_000 })
        // The sign is on its way here: its answer has not come.
        atTold = noted.mock.calls.map((c) => c[1])
        return { ...HELD, endsAt: 222_000 }
      }),
      grantGift: vi.fn(async () => ({ ok: true, hold: 'accepted' }) as const),
    })
    expect(atTold).toEqual([{ requestId: 'req', endsAt: 222_000 }])
    noted.mockRestore()
  })

  it('a hold told and then let go unsigned leaves the record: a reload says what it said before holds', async () => {
    const noted = vi.spyOn(firstTipWriter, 'heldTip')
    await press({
      holdFirstTip: vi.fn(async (input) => {
        input.onHold?.({ requestId: 'req', endsAt: 222_000 })
        return null
      }),
      grantGift: vi.fn(async () => ({ ok: true }) as const),
    })
    expect(noted.mock.calls.map((c) => c[1])).toEqual([
      { requestId: 'req', endsAt: 222_000 },
      null,
    ])
    noted.mockRestore()
  })

  it('a hold that answers after its run ended is not written', async () => {
    const noted = vi.spyOn(firstTipWriter, 'heldTip')
    let told:
      | ((held: { requestId: string; endsAt: number }) => void)
      | undefined
    const r = await press({
      holdFirstTip: vi.fn((input) => {
        told = input.onHold
        return new Promise<never>(() => {})
      }),
      grantGift: vi.fn(async () => ({ ok: true, hold: 'waiting' }) as const),
    })
    r.flow.stop()
    await flush()
    told?.({ requestId: 'req', endsAt: 222_000 })
    expect({ told: typeof told, noted: noted.mock.calls }).toEqual({
      told: 'function',
      noted: [],
    })
    noted.mockRestore()
  })

  it('no hold: nothing is written of one', async () => {
    const noted = vi.spyOn(firstTipWriter, 'heldTip')
    await press({
      holdFirstTip: vi.fn(async () => null),
      grantGift: vi.fn(async () => ({ ok: true }) as const),
    })
    expect(noted).not.toHaveBeenCalled()
    noted.mockRestore()
  })

  it.each(['accepted', 'failed', 'ended'] as const)(
    'a held tip ending as %s is never handed for another signature',
    async (status) => {
      const end = manual<'accepted' | 'failed' | 'ended'>()
      const follow = vi.spyOn(firstTipWriter, 'followHeld')
      const r = await press({
        holdFirstTip: vi.fn(async () => HELD),
        heldEnd: end.fn as never,
        releaseHeld: vi.fn(),
        grantGift: vi.fn(async () => ({ ok: true, hold: 'waiting' }) as const),
      })
      expect(firstTip.get().phase).toBe('opening')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      end.calls[0]!.resolve(status)
      for (let i = 0; i < 4; i++) await flush()
      expect(readyFirst()).toBeUndefined()
      expect(r.services.releaseHeld).not.toHaveBeenCalled()
      if (status === 'failed') expect(firstTip.get().phase).toBe('refused')
      else
        expect(follow).toHaveBeenCalledWith(
          expect.any(String),
          'acct',
          HELD,
          status === 'accepted'
        )
      follow.mockRestore()
    }
  )

  it('a grant that includes acceptance does not ask for a second signature or wait', async () => {
    const r = await press({
      holdFirstTip: vi.fn(async () => HELD),
      heldEnd: vi.fn(),
      releaseHeld: vi.fn(),
      grantGift: vi.fn(async () => ({ ok: true, hold: 'accepted' }) as const),
    })
    expect(r.services.heldEnd).not.toHaveBeenCalled()
    expect(r.services.releaseHeld).not.toHaveBeenCalled()
    expect(firstTip.get().phase).toBe('idle')
  })

  it('no hold (refused, or a server without them): the press goes on as before', async () => {
    const prepared = { prepareId: 'p1' } as never
    const heldEnd = vi.fn()
    const releaseHeld = vi.fn()
    await press({
      holdFirstTip: vi.fn(async () => null),
      heldEnd,
      releaseHeld,
      grantGift: vi.fn(async () => ({ ok: true, prepared }) as const),
    })
    expect(readyFirst()?.prepared).toBe(prepared)
    expect(heldEnd).not.toHaveBeenCalled()
    expect(releaseHeld).not.toHaveBeenCalled()
  })

  it('a hold that throws is no hold', async () => {
    await press({
      holdFirstTip: vi.fn(async () => {
        throw new Error('no answer')
      }),
      heldEnd: vi.fn(),
    })
    expect(firstTip.get().phase).toBe('ready')
  })

  it('a gift refused for good lets its held tip go: not sent', async () => {
    const releaseHeld = vi.fn(async () => 'released' as const)
    const r = await press({
      holdFirstTip: vi.fn(async () => HELD),
      releaseHeld,
      grantGift: vi.fn(async () => ({ ok: false, reason: 'paused' }) as const),
    })
    expect(releaseHeld).toHaveBeenCalledTimes(1)
    expect(firstTip.get().phase).not.toBe('ready')
    expect(r.flow.get()).toEqual({ name: 'refused', reason: 'paused' })
  })

  it('a gift refused while Quilltip accepted the held tip: no new signature', async () => {
    const releaseHeld = vi.fn(async () => 'accepted' as const)
    await press({
      holdFirstTip: vi.fn(async () => HELD),
      releaseHeld,
      heldEnd: vi.fn(),
      grantGift: vi.fn(async () => ({ ok: false, reason: 'paused' }) as const),
    })
    expect(releaseHeld).toHaveBeenCalledTimes(1)
    expect(firstTip.get().phase).not.toBe('ready')
    expect(giftMark.had('acct')).toBe(true)
  })

  it('a release with no answer is followed without a second send', async () => {
    const releaseHeld = vi.fn(async () => 'unknown' as const)
    await press({
      holdFirstTip: vi.fn(async () => HELD),
      releaseHeld,
      grantGift: vi.fn(async () => ({ ok: false, reason: 'paused' }) as const),
    })
    await flush()
    expect(releaseHeld).toHaveBeenCalledTimes(1)
    expect(firstTip.get().phase).not.toBe('refused')
  })

  it('a device error cannot declare failure while release is unresolved', async () => {
    const follow = vi.spyOn(firstTipWriter, 'followHeld')
    await press({
      holdFirstTip: vi.fn(async () => HELD),
      releaseHeld: vi.fn(async () => {
        throw new Error('offline')
      }),
      grantGift: vi.fn(async () => {
        throw new NewcomerError('failed', 'device')
      }),
    })
    expect(follow).toHaveBeenCalledWith(expect.any(String), 'acct', HELD, false)
    expect(phases).not.toContain('refused')
    expect(phases).not.toContain('ready')
  })
  it('the grant can confirm a hold even when its local reply went missing', async () => {
    const follow = vi.spyOn(firstTipWriter, 'followHeld')
    await press({
      holdFirstTip: vi.fn(async () => null),
      grantGift: vi.fn(async () => ({ ok: true, hold: 'accepted' }) as const),
    })
    expect(follow).toHaveBeenCalledWith(
      expect.any(String),
      'acct',
      expect.objectContaining({ requestId: expect.any(String) }),
      true
    )
    expect(phases).not.toContain('ready')
  })

  it('a run that fails after the hold lets it go', async () => {
    const releaseHeld = vi.fn(async () => 'released' as const)
    await press({
      holdFirstTip: vi.fn(async () => HELD),
      releaseHeld,
      grantGift: vi.fn(async () => {
        throw new NewcomerError('failed', 'device')
      }),
    })
    await flush()
    expect(releaseHeld).toHaveBeenCalledTimes(1)
    expect(firstTip.get().phase).not.toBe('ready')
  })

  it('an unresolved tip is never handed off or released', async () => {
    const releaseHeld = vi.fn()
    await press({
      holdFirstTip: vi.fn(async () => HELD),
      releaseHeld,
      heldEnd: vi.fn(async () => 'ended' as const),
      grantGift: vi.fn(async () => ({ ok: true, hold: 'waiting' }) as const),
    })
    await flush()
    expect(firstTip.get().phase).not.toBe('ready')
    expect(releaseHeld).not.toHaveBeenCalled()
  })
})
