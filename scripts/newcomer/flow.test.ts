import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import {
  firstTip,
  firstTipUnderWay,
  firstTipWriter,
  HANDED_LIMIT_MS,
  SLOW_AFTER_MS,
} from '@/shell/firstTip'
import {
  createFlow,
  FLOW_LIMIT_MS,
  PENDING_RETRY_MS,
  SLOWER_AFTER_MS,
  type TipIntent,
} from '@/components/newcomer/flow'
import {
  NewcomerError,
  type GiftResult,
  type NewcomerServices,
  type Prepared,
} from '@/components/newcomer/services'
import { tabLock, LOCK_KEY, LOCK_STALE_MS } from '@/components/newcomer/tabLock'
import { words } from '@/components/newcomer/words'

const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: {
    text: 'You cannot write a person next to a tap at a gate.',
    startOffset: 10,
    endOffset: 61,
  },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
}) as TipIntent

const gift = { cents: 500, display: '$5.00', short: '$5' }
const perTip = gift

/** A promise the test settles by hand. */
function later<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

function setup(
  over: Partial<NewcomerServices> = {},
  mode: Prepared['mode'] = 'grant'
) {
  const calls: string[] = []
  const services: NewcomerServices = {
    support: () => 'yes',
    prepare: vi.fn(async () => ({ create: 'challenge', mode, gift, perTip })),
    createPasskey: vi.fn(() => {
      calls.push('createPasskey')
      return Promise.resolve({ passkey: 'pk' })
    }),
    openAccount: vi.fn(async () => {
      calls.push('openAccount')
      return { address: 'CABC' }
    }),
    deviceKey: vi.fn(async () => ({ publicKey: 'dev', extractable: false })),
    grantGift: vi.fn(async (): Promise<GiftResult> => {
      calls.push('grantGift')
      return { ok: true }
    }),
    prepareDeposit: vi.fn(async () => ({ request: 'req' })),
    approveDeposit: vi.fn(() => {
      calls.push('approveDeposit')
      return Promise.resolve({ signed: 'sig' })
    }),
    submitDeposit: vi.fn(async () => {}),
    registerGiftKey: vi.fn(async () => ({ ok: true }) as const),
    preparePhone: vi.fn(async () => ({ request: 'p' })),
    approvePhone: vi.fn(async () => ({ signed: 's' })),
    submitPhone: vi.fn(async () => {}),
    ...over,
  }
  const ui = { open: vi.fn(), close: vi.fn(), toast: vi.fn() }
  const timers: { ms: number; run: () => void }[] = []
  const store = new Map<string, string>()
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
  const flow = createFlow({
    services,
    ui,
    lock: tabLock(storage, 'tab-a'),
    after: (ms, run) => {
      const t = { ms, run }
      timers.push(t)
      return () => {
        const i = timers.indexOf(t)
        if (i >= 0) timers.splice(i, 1)
      }
    },
  })
  return { flow, services, ui, timers, calls, store, storage }
}

/** Opens the sheet and waits for the prepared answer. */
async function opened(s: ReturnType<typeof setup>) {
  s.flow.open(intent)
  await tick()
  return s
}

beforeEach(() => {
  firstTipWriter.set({ phase: 'idle' })
  firstTipWriter.setResumable(false)
})
afterEach(() => vi.restoreAllMocks())

describe('the start sheet', () => {
  it('prepares when the sheet opens, then shows the start', async () => {
    const s = setup()
    s.flow.open(intent)
    expect(s.flow.get()).toEqual({ name: 'preparing' })
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
  })

  it('calls the system prompt before create() returns: nothing awaited first', async () => {
    const s = await opened(setup())
    s.flow.create()
    // Synchronously, inside the tap.
    expect(s.services.createPasskey).toHaveBeenCalledWith('challenge')
    expect(s.flow.get()).toEqual({ name: 'prompting' })
  })

  it('never gates on the platform check: support comes from the service', async () => {
    const s = await opened(setup({ support: () => 'in-app' }))
    expect(s.flow.get()).toEqual({ name: 'unsupported', why: 'in-app' })
    const t = await opened(setup({ support: () => 'no' }))
    expect(t.flow.get()).toEqual({ name: 'unsupported', why: 'no' })
  })

  it('offline at open: the press asks again and makes no prompt', async () => {
    const prepare = vi
      .fn()
      .mockRejectedValueOnce(new NewcomerError('network'))
      .mockResolvedValueOnce({ create: 'c2', mode: 'grant', gift, perTip })
    const s = await opened(setup({ prepare }))
    expect(s.flow.get()).toEqual({ name: 'start', note: 'offline' })
    s.flow.create()
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
  })

  it('no first tip with a passkey now: says so before the press, and asks for no passkey', async () => {
    const prepare = vi.fn(async () => ({
      create: 'c',
      mode: 'none' as const,
      gift,
      perTip,
    }))
    const s = await opened(setup({ prepare }))
    expect(s.flow.get()).toEqual({ name: 'no-gift' })
    s.flow.create()
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    expect(firstTip.get().phase).toBe('idle')
  })
})

describe('the system sheet', () => {
  it.each([
    ['cancelled', 'cancelled'],
    ['expired', 'cancelled'],
    ['exists', 'exists'],
    ['network', 'offline'],
    ['failed', 'failed'],
  ] as const)(
    '%s: back to the same sentence with the note %s, nothing sent',
    async (kind, note) => {
      const s = await opened(
        setup({
          createPasskey: vi.fn(() => Promise.reject(new NewcomerError(kind))),
        })
      )
      s.flow.create()
      await tick()
      expect(s.flow.get()).toEqual({ name: 'start', note })
      expect(s.services.openAccount).not.toHaveBeenCalled()
      expect(firstTip.get().phase).toBe('idle')
      // The lock is free for the next press.
      expect(s.store.has(LOCK_KEY)).toBe(false)
    }
  )

  it('a challenge that ran out is prepared again for the next press', async () => {
    const s = await opened(
      setup({
        createPasskey: vi.fn(() =>
          Promise.reject(new NewcomerError('expired'))
        ),
      })
    )
    s.flow.create()
    await tick()
    await tick()
    expect(s.services.prepare).toHaveBeenCalledTimes(2)
  })

  it('unsupported after all: the email route', async () => {
    const s = await opened(
      setup({
        createPasskey: vi.fn(() =>
          Promise.reject(new NewcomerError('unsupported'))
        ),
      })
    )
    s.flow.create()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'unsupported', why: 'no' })
  })
})

describe('one prompt: the gift', () => {
  it('closes the sheet at once; the bar takes the tip, then gets it ready to send', async () => {
    const account = later<{ address: string }>()
    const s = await opened(setup({ openAccount: vi.fn(() => account.promise) }))
    s.flow.create()
    await tick()
    expect(s.ui.close).toHaveBeenCalledTimes(1)
    expect(s.flow.get()).toEqual({ name: 'away' })
    const opening = firstTip.get()
    expect(opening).toMatchObject({
      phase: 'opening',
      articleId: 'a1',
      amount: intent.amount,
      passage: intent.passage,
      detail: words.opening,
    })
    account.resolve({ address: 'CABC' })
    await tick()
    await tick()
    expect(s.services.grantGift).toHaveBeenCalledWith({
      address: 'CABC',
      devicePublicKey: 'dev',
    })
    expect(firstTip.get()).toMatchObject({
      phase: 'ready',
      articleId: 'a1',
      amount: intent.amount,
    })
    // The bar sends it and says so: the store goes idle.
    const ready = firstTip.get()
    if (ready.phase !== 'ready') throw new Error('not ready')
    firstTip.handed(ready.id)
    // The bar's controller is sending: still nothing accepted.
    expect(firstTip.get().phase).toBe('handed')
    firstTip.settled(ready.id)
    expect(firstTip.get().phase).toBe('idle')
  })

  it('says it is still sending from 8 s, without moving anything else', async () => {
    const s = await opened(
      setup({ openAccount: vi.fn(() => new Promise<never>(() => {})) })
    )
    s.flow.create()
    await tick()
    const slow = s.timers.find((t) => t.ms === SLOW_AFTER_MS)
    expect(slow).toBeDefined()
    slow!.run()
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      detail: words.slow,
    })
  })

  it.each(['run-out', 'had-today', 'paused'] as const)(
    'gift refused (%s): the account is ready, the tip was not sent',
    async (reason) => {
      const s = await opened(
        setup({
          grantGift: vi.fn(async () => ({ ok: false as const, reason })),
        })
      )
      s.flow.create()
      await tick()
      await tick()
      await tick()
      expect(firstTip.get().phase).toBe('refused')
      expect(s.flow.get()).toEqual({ name: 'refused', reason })
      expect(s.ui.open).toHaveBeenCalledWith(intent)
      expect(words.refused[reason]).toMatch(/not sent/)
    }
  )

  it('no answer from the gift: Try again sends the same tip, with no new passkey', async () => {
    const grantGift = vi
      .fn()
      .mockRejectedValueOnce(new NewcomerError('network'))
      .mockResolvedValueOnce({ ok: true })
    const s = await opened(setup({ grantGift }))
    s.flow.create()
    await tick()
    await tick()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'network' })
    s.flow.retry()
    expect(firstTip.get().phase).toBe('opening')
    await tick()
    await tick()
    await tick()
    expect(firstTip.get().phase).toBe('ready')
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    expect(s.services.openAccount).toHaveBeenCalledTimes(1)
  })

  it('the account did not open: Try again opens it with the same passkey', async () => {
    const openAccount = vi
      .fn()
      .mockRejectedValueOnce(new NewcomerError('network'))
      .mockResolvedValueOnce({ address: 'CABC' })
    const s = await opened(setup({ openAccount }))
    s.flow.create()
    await tick()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'account-failed' })
    expect(firstTip.get().phase).toBe('refused')
    s.flow.retry()
    await tick()
    await tick()
    await tick()
    expect(firstTip.get().phase).toBe('ready')
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
  })

  it('Not now after a refusal: the bar is back to idle, nothing sent', async () => {
    const s = await opened(
      setup({
        grantGift: vi.fn(async () => ({
          ok: false as const,
          reason: 'run-out' as const,
        })),
      })
    )
    s.flow.create()
    await tick()
    await tick()
    await tick()
    s.flow.dismiss()
    expect(firstTip.get().phase).toBe('idle')
  })

  it('a second tab making the account: told so, no prompt', async () => {
    const s = await opened(setup())
    s.store.set(LOCK_KEY, JSON.stringify({ tab: 'tab-b', at: Date.now() }))
    s.flow.create()
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    expect(s.flow.get()).toEqual({ name: 'other-tab' })
  })

  it('a lock left by a tab that went away does not block', async () => {
    const s = await opened(setup())
    s.store.set(
      LOCK_KEY,
      JSON.stringify({ tab: 'tab-b', at: Date.now() - LOCK_STALE_MS - 1 })
    )
    s.flow.create()
    expect(s.services.createPasskey).toHaveBeenCalled()
  })

  it('counts exactly one system prompt on the main path', async () => {
    const s = await opened(setup())
    s.flow.create()
    await tick()
    await tick()
    await tick()
    expect(firstTip.get().phase).toBe('ready')
    const prompts = s.calls.filter(
      (c) => c === 'createPasskey' || c === 'approveDeposit'
    )
    expect(prompts).toEqual(['createPasskey'])
  })
})

describe('two prompts: the fallback', () => {
  it('shows the second screen at once, readies it, then the second prompt sends', async () => {
    const deposit = later<{ request: string }>()
    const s = await opened(
      setup({ prepareDeposit: vi.fn(() => deposit.promise) }, 'two-step')
    )
    s.flow.create()
    await tick()
    expect(s.ui.close).not.toHaveBeenCalled()
    expect(s.flow.get()).toEqual({
      name: 'have',
      ready: false,
      slow: false,
      approving: false,
    })
    // Pressing before it is ready does nothing.
    s.flow.approve()
    expect(s.services.approveDeposit).not.toHaveBeenCalled()
    deposit.resolve({ request: 'req' })
    await tick()
    await tick()
    await tick()
    expect(s.flow.get()).toEqual({
      name: 'have',
      ready: true,
      slow: false,
      approving: false,
    })
    s.flow.approve()
    // The second prompt, synchronously inside the tap.
    expect(s.services.approveDeposit).toHaveBeenCalledWith({ request: 'req' })
    await tick()
    expect(s.ui.close).toHaveBeenCalledTimes(1)
    await tick()
    expect(firstTip.get().phase).toBe('ready')
    const prompts = s.calls.filter(
      (c) => c === 'createPasskey' || c === 'approveDeposit'
    )
    expect(prompts).toEqual(['createPasskey', 'approveDeposit'])
  })

  it('says the wait is long past 10 s, inside the button', async () => {
    const s = await opened(
      setup(
        { prepareDeposit: vi.fn(() => new Promise<never>(() => {})) },
        'two-step'
      )
    )
    s.flow.create()
    await tick()
    await tick()
    s.timers.find((t) => t.ms === SLOWER_AFTER_MS)!.run()
    expect(s.flow.get()).toMatchObject({ name: 'have', slow: true })
  })

  it('cancel at the second prompt: stays, and says nothing was sent', async () => {
    const s = await opened(
      setup(
        {
          approveDeposit: vi.fn(() =>
            Promise.reject(new NewcomerError('cancelled'))
          ),
        },
        'two-step'
      )
    )
    s.flow.create()
    for (let i = 0; i < 5; i++) await tick()
    s.flow.approve()
    await tick()
    expect(s.flow.get()).toEqual({
      name: 'have',
      ready: true,
      slow: false,
      approving: false,
    })
    expect(s.ui.toast).toHaveBeenCalledWith({
      title: words.nothingSentTitle,
      body: words.giftWaits('$5'),
    })
    expect(firstTip.get().phase).toBe('idle')
  })

  it('Not now on the second screen: the next tip press comes back here', async () => {
    const s = await opened(setup({}, 'two-step'))
    s.flow.create()
    for (let i = 0; i < 5; i++) await tick()
    s.flow.dismiss()
    expect(firstTip.resumable()).toBe(true)
    expect(s.ui.toast).toHaveBeenCalledWith({
      title: words.nothingSentTitle,
      body: words.giftWaitsLater('$5'),
    })
    s.flow.open(intent)
    expect(s.flow.get()).toMatchObject({ name: 'have', ready: true })
  })

  it('the approval did not land: nothing sent, a fresh request for the next press', async () => {
    const s = await opened(
      setup(
        {
          submitDeposit: vi.fn(() =>
            Promise.reject(new NewcomerError('network'))
          ),
        },
        'two-step'
      )
    )
    s.flow.create()
    for (let i = 0; i < 5; i++) await tick()
    s.flow.approve()
    for (let i = 0; i < 3; i++) await tick()
    expect(firstTip.get().phase).toBe('refused')
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'network' })
    s.flow.retry()
    expect(s.flow.get()).toMatchObject({ name: 'have', ready: false })
    for (let i = 0; i < 5; i++) await tick()
    expect(s.services.prepareDeposit).toHaveBeenCalledTimes(2)
  })
})

describe('the tab lock', () => {
  it('lets the same tab take it again, and storage that throws refuses nothing', () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    }
    const a = tabLock(storage, 'a')
    const b = tabLock(storage, 'b')
    expect(a.take()).toBe(true)
    expect(a.take()).toBe(true)
    expect(b.take()).toBe(false)
    a.release()
    expect(b.take()).toBe(true)
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {},
      removeItem: () => {},
    }
    expect(tabLock(broken, 'c').take()).toBe(true)
    expect(tabLock(null, 'd').take()).toBe(true)
  })
})

describe('after the first tip', () => {
  it('a later signed-out press starts afresh, never on the old account', async () => {
    const s = await opened(setup())
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    const ready = firstTip.get()
    if (ready.phase !== 'ready') throw new Error('not ready')
    firstTip.handed(ready.id)
    firstTip.settled(ready.id)
    // Signed out later, and a new press on this page: a new challenge.
    s.flow.open(intent)
    expect(s.flow.get()).toEqual({ name: 'preparing' })
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    expect(s.services.prepare).toHaveBeenCalledTimes(2)
    s.flow.create()
    expect(s.services.createPasskey).toHaveBeenCalledTimes(2)
  })

  it('frees the lock when the account does not open, so another tab may try', async () => {
    const s = await opened(
      setup({
        openAccount: vi.fn(() => Promise.reject(new NewcomerError('network'))),
      })
    )
    s.flow.create()
    for (let i = 0; i < 3; i++) await tick()
    expect(s.flow.get()).toEqual({ name: 'account-failed' })
    expect(s.store.has(LOCK_KEY)).toBe(false)
  })
})

describe('what the independent read found', () => {
  const other = tipIntent({
    path: '/tomas/ledger',
    articleId: 'a1',
    passage: { text: 'It is the line.', startOffset: 300, endOffset: 315 },
    amount: { cents: 500, display: '$5.00', short: '$5' },
    writer: 'Tomás Reyes',
  }) as TipIntent

  it('a press after the two-step "Not now" sends what that press showed', async () => {
    const s = await opened(setup({}, 'two-step'))
    s.flow.create()
    for (let i = 0; i < 5; i++) await tick()
    s.flow.dismiss()
    s.flow.open(other)
    expect(s.flow.shown(other)).toBe(other)
    s.flow.approve()
    for (let i = 0; i < 3; i++) await tick()
    expect(firstTip.get()).toMatchObject({
      phase: 'ready',
      amount: other.amount,
      passage: other.passage,
    })
  })

  it('a press elsewhere while the account opens says so, with no dead button', async () => {
    const s = await opened(
      setup({ openAccount: vi.fn(() => new Promise<never>(() => {})) })
    )
    s.flow.create()
    await tick()
    s.flow.open(other)
    expect(s.flow.get()).toEqual({ name: 'still-opening' })
    // The tip under way keeps its own line.
    expect(s.flow.shown(other)).toBe(intent)
    s.flow.dismiss()
    expect(s.flow.get()).toEqual({ name: 'away' })
  })

  it('"Not now" on the two-step screen before the account opens still comes back', async () => {
    const account = later<{ address: string }>()
    const s = await opened(
      setup({ openAccount: vi.fn(() => account.promise) }, 'two-step')
    )
    s.flow.create()
    await tick()
    s.flow.dismiss()
    expect(firstTip.resumable()).toBe(true)
    expect(s.store.has(LOCK_KEY)).toBe(false)
  })

  it('a gift that fails after the account opened never says the account did not open', async () => {
    const s = await opened(
      setup(
        {
          prepareDeposit: vi.fn(() =>
            Promise.reject(new NewcomerError('network'))
          ),
        },
        'two-step'
      )
    )
    s.flow.create()
    for (let i = 0; i < 5; i++) await tick()
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'network' })
  })

  it('a browser that keeps no key is told so, not "testnet did not answer"', async () => {
    const s = await opened(
      setup({ deviceKey: vi.fn(() => Promise.reject(new Error('IndexedDB'))) })
    )
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'device' })
  })

  it('the balance stays hidden while the bar sends, until it settles', () => {
    firstTipWriter.set({
      phase: 'ready',
      id: 'x',
      articleId: 'a1',
      passage: null,
      amount: intent.amount,
    })
    firstTip.handed('x')
    expect(firstTipUnderWay()).toBe(true)
    firstTip.settled('x')
    expect(firstTipUnderWay()).toBe(false)
  })

  it('a writer tip with no line never says "for this line"', () => {
    expect(words.approveTip('$1', 'Tomás', false).join('')).toBe('$1 to Tomás')
    expect(words.approveTip('$1', 'Tomás', true).join('')).toBe(
      '$1 to Tomás for this line'
    )
  })
})

describe('the overall end', () => {
  it('no account in time: the tip is not sent, and the sheet says the account did not open', async () => {
    const s = await opened(
      setup({ openAccount: vi.fn(() => new Promise<never>(() => {})) })
    )
    s.flow.create()
    await tick()
    s.timers.find((t) => t.ms === FLOW_LIMIT_MS)!.run()
    expect(firstTip.get().phase).toBe('refused')
    expect(s.flow.get()).toEqual({ name: 'account-failed' })
    expect(s.ui.open).toHaveBeenCalledWith(intent)
    expect(s.store.has(LOCK_KEY)).toBe(false)
  })

  it('an account but no gift in time: refused as no answer, the account kept', async () => {
    const s = await opened(
      setup({ grantGift: vi.fn(() => new Promise<never>(() => {})) })
    )
    s.flow.create()
    for (let i = 0; i < 3; i++) await tick()
    s.timers.find((t) => t.ms === FLOW_LIMIT_MS)!.run()
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'network' })
  })
})

describe('the figures hold, phase by phase', () => {
  const base = {
    id: 'p',
    articleId: 'a1',
    passage: null,
    amount: { cents: 100, display: '$1.00', short: '$1' },
  }
  it.each([
    [{ phase: 'idle' as const }, false],
    [{ ...base, phase: 'opening' as const, detail: '' }, true],
    [{ ...base, phase: 'ready' as const }, true],
    [{ phase: 'handed' as const, id: 'p', articleId: 'a1' }, true],
    [{ phase: 'refused' as const, id: 'p', articleId: 'a1' }, false],
  ])('%o holds: %s', (state, held) => {
    firstTipWriter.set(state)
    expect(firstTipUnderWay()).toBe(held)
  })

  it('a handed tip the bar never settles stops holding at its limit', () => {
    vi.useFakeTimers()
    try {
      firstTipWriter.set({ ...base, phase: 'ready' })
      firstTip.handed('p')
      expect(firstTipUnderWay()).toBe(true)
      vi.advanceTimersByTime(HANDED_LIMIT_MS)
      expect(firstTipUnderWay()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('above what a first tip can be', () => {
  it('keeps the amount as asked and makes no prompt', async () => {
    const fifty = tipIntent({
      path: '/tomas/ledger',
      articleId: 'a1',
      passage: null,
      amount: { cents: 5000, display: '$50.00', short: '$50' },
      writer: 'Tomás Reyes',
    }) as TipIntent
    const s = setup()
    s.flow.open(fifty)
    await tick()
    expect(s.flow.firstTipLimit()).toEqual(gift)
    s.flow.create()
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    expect(s.flow.intent()?.amount).toEqual(fifty.amount)
  })
})

describe('a grant sent and not yet confirmed', () => {
  it('keeps the bar waiting, asks again, and the tip goes when it lands', async () => {
    const grantGift = vi
      .fn()
      .mockResolvedValueOnce({ ok: 'pending' })
      .mockResolvedValueOnce({ ok: true })
    const s = await opened(setup({ grantGift }))
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      detail: words.slow,
    })
    s.timers.find((t) => t.ms === PENDING_RETRY_MS)!.run()
    for (let i = 0; i < 4; i++) await tick()
    expect(grantGift).toHaveBeenCalledTimes(2)
    expect(firstTip.get().phase).toBe('ready')
  })
})

describe('the live availability', () => {
  it('turns the start sheet to the other ways in, and back, before any press', async () => {
    let tell: (available: boolean) => void = () => {}
    const s = await opened(
      setup({
        watchAvailable: (onChange) => {
          tell = onChange
          return () => {}
        },
      })
    )
    s.flow.watch()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    tell(false)
    expect(s.flow.get()).toEqual({ name: 'no-gift' })
    tell(true)
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
  })
})

describe('practice money already on another browser', () => {
  it('is not success: the tip was not sent, and the sheet says where it is', async () => {
    const s = await opened(
      setup({
        grantGift: vi.fn(async () => ({
          ok: false as const,
          reason: 'elsewhere' as const,
        })),
      })
    )
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    expect(firstTip.get().phase).toBe('refused')
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'elsewhere' })
    expect(words.refused.elsewhere).toMatch(/not sent/)
  })
})
