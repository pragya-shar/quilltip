// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTip, firstTipWriter, SLOW_AFTER_MS } from '@/shell/firstTip'
import {
  createFlow,
  OFFER_AGAIN_MS,
  type TipIntent,
} from '@/components/newcomer/flow'
import {
  NewcomerError,
  type GiftResult,
  type NewcomerServices,
  type Offer,
  type SaveResult,
} from '@/components/newcomer/services'
import { tabLock, LOCK_KEY } from '@/components/newcomer/tabLock'
import { savedWords } from '@/shell/savedTipWords'
import { words } from '@/components/newcomer/words'
import { writeToken } from '../payments/sessionToken'

/**
 * A first tip saved while the network costs too much for a first gift, from
 * the press to the saved tip (components/newcomer/flow.ts): one passkey, one
 * request until its outcome is known, never a gift asked for, and never a
 * word that it was sent. And the offer read again when the price has changed
 * since the press.
 */

const tip = (cents = 100, articleId = 'a1') =>
  tipIntent({
    path: '/tomas/ledger',
    articleId,
    passage: { text: 'A gate and a tap.', startOffset: 10, endOffset: 27 },
    amount: { cents, display: `$${cents / 100}.00`, short: `$${cents / 100}` },
    writer: 'Tomás Reyes',
  }) as TipIntent
const intent = tip()

const five = { cents: 500, display: '$5.00', short: '$5' }
const one = { cents: 100, display: '$1.00', short: '$1' }
const SAVE: Offer = { mode: 'save', gift: five, perTip: one, days: 7 }
const GRANT: Offer = { mode: 'grant', gift: five, perTip: five }
const NONE: Offer = { mode: 'none', gift: five, perTip: five }
const ENDS = 1_800_000_000_000

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0))
}

type Asked = Parameters<NonNullable<NewcomerServices['saveFirstTip']>>[0]
type OpenArgs = Parameters<NewcomerServices['openAccount']>

function setup(over: Partial<NewcomerServices> = {}, offer: Offer = SAVE) {
  const calls: string[] = []
  const asks: Asked[] = []
  /** What each ask to save answers in turn, the last one kept. */
  const answers: (SaveResult | Error)[] = [{ ok: true, endsAt: ENDS }]
  const gifts: (GiftResult | Error)[] = [{ ok: true }]
  const next = <T>(queue: (T | Error)[]) => {
    const value = queue.length > 1 ? queue.shift()! : queue[0]!
    if (value instanceof Error) throw value
    return value
  }
  let user: string | null = null
  const as = (id: string | null) => {
    user = id
    writeToken(id ? `${id}|s1` : null)
  }
  const services: NewcomerServices = {
    support: () => 'yes',
    prepare: vi.fn(async () => ({ create: 'challenge', ...offer })),
    notePress: async () => 0.12,
    createPasskey: vi.fn(async () => {
      calls.push('createPasskey')
      return { passkey: 'pk' }
    }),
    openAccount: vi.fn(async () => {
      calls.push('openAccount')
      as('reader-1')
      return { account: 'cred-1', user: 'reader-1' }
    }),
    deviceKey: vi.fn(async () => ({ publicKey: 'dev', extractable: false })),
    grantGift: vi.fn(async (): Promise<GiftResult> => {
      calls.push('grantGift')
      return next(gifts)
    }),
    registerGiftKey: vi.fn(async () => ({ ok: true }) as const),
    giftKey: vi.fn(async () => ({ held: false }) as const),
    account: () => 'acct-1',
    forgetGiftKey: vi.fn(async () => {}),
    retryAccount: vi.fn(async () => {
      calls.push('retryAccount')
      return true
    }),
    signInWithPasskey: vi.fn(async () => {
      calls.push('signIn')
      as('reader-1')
      return { account: 'cred-1', user: 'reader-1' }
    }),
    readySignIn: vi.fn(async () => 'here' as const),
    saveFirstTip: vi.fn(async (input: Asked) => {
      calls.push('save')
      asks.push(input)
      return next(answers)
    }),
    ...over,
  }
  const ui = { open: vi.fn(), close: vi.fn() }
  const timers: { ms: number; run: () => void }[] = []
  const store = new Map<string, string>()
  const flow = createFlow({
    services,
    ui,
    lock: tabLock(
      {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      'tab-a',
      Date.now,
      () => null
    ),
    after: (ms, run) => {
      const t = { ms, run }
      timers.push(t)
      return () => {
        const i = timers.indexOf(t)
        if (i >= 0) timers.splice(i, 1)
      }
    },
    sessionUser: () => user,
  })
  const seen: string[] = []
  const stop = firstTip.subscribe(() => {
    const state = firstTip.get()
    seen.push(state.phase)
  })
  ends.push(() => {
    stop()
    flow.stop()
  })
  const due = (ms: number) => {
    for (const t of timers.filter((x) => x.ms === ms)) {
      timers.splice(timers.indexOf(t), 1)
      t.run()
    }
  }
  /** Every wait of the page is over. */
  const dueAll = () => {
    for (const t of timers.splice(0)) t.run()
  }
  return {
    flow,
    services,
    ui,
    calls,
    dueAll,
    asks,
    answers,
    gifts,
    as,
    seen,
    due,
    store,
  }
}
const ends: (() => void)[] = []

/** The sheet opened for a tip, and its primary pressed. */
async function pressed<S extends ReturnType<typeof setup>>(
  s: S,
  next = intent
) {
  s.flow.open(next, { articleTitle: 'The ledger', payTo: 'GWRITER' })
  await settle()
  s.flow.create()
  await settle()
  return s
}
/** Pressed once with these answers. */
async function saving(...answers: (SaveResult | Error)[]) {
  const s = setup()
  s.answers.splice(0, 1, ...answers)
  return pressed(s)
}

beforeEach(() => {
  localStorage.clear()
  writeToken(null)
  firstTipWriter.set({ phase: 'idle' })
  firstTipWriter.pressing(false)
})
afterEach(() => {
  ends.splice(0).forEach((end) => end())
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('a press while a first gift costs too much', () => {
  it('makes one passkey and one account, saves the tip, and asks for no gift', async () => {
    const granted = vi.spyOn(firstTipWriter, 'grantAsked')
    const s = await pressed(setup())
    expect(s.calls).toEqual(['createPasskey', 'openAccount', 'save'])
    expect(s.asks[0]).toMatchObject({
      tip: {
        requestId: expect.stringMatching(/^none-[0-9a-f-]{36}$/),
        articleId: 'a1',
        amountCents: 100,
        highlight: { startOffset: 10, endOffset: 27 },
      },
      devicePublicKey: 'dev',
      extractable: false,
      payTo: 'GWRITER',
      reader: 'reader-1',
    })
    expect(await s.asks[0]!.priceUsd).toBe(0.12)
    expect(firstTip.get()).toEqual({
      phase: 'saved',
      id: s.asks[0]!.tip.requestId,
      reader: 'reader-1',
      articleId: 'a1',
      path: '/tomas/ledger',
      passage: intent.passage,
      amount: intent.amount,
      about: { amount: '$1', writer: 'Tomás Reyes', title: 'The ledger' },
      endsAt: ENDS,
    })
    expect(s.seen).toEqual(['opening', 'saved'])
    expect(s.flow.get()).toEqual({ name: 'away' })
    expect(s.ui.close).toHaveBeenCalled()
    expect(s.ui.open).not.toHaveBeenCalled()
    // No gift is on its way, so no page may wait for one.
    expect(granted).not.toHaveBeenCalled()
    // The next press, here or in another tab, is free.
    expect(s.store.has(LOCK_KEY)).toBe(false)
    expect(s.asks[0]!.signal!.aborted).toBe(true)
  })

  it('keeps for a reload whose account it opened, from the passkey until the tip is saved', async () => {
    const record = () =>
      JSON.parse(localStorage.getItem('qt:first-tip:started') ?? 'null')
    let open!: () => void
    const opens = new Promise<void>((resolve) => (open = resolve))
    let answer!: (value: SaveResult) => void
    const s = setup({
      saveFirstTip: vi.fn(
        () => new Promise<SaveResult>((resolve) => (answer = resolve))
      ),
    })
    const { openAccount } = s.services
    s.services.openAccount = vi.fn(async (...args: OpenArgs) => {
      await opens
      return openAccount(...args)
    })
    await pressed(s)
    // Not signed in yet: the record is nobody's.
    expect(record()).toMatchObject({ articleId: 'a1', user: null })
    expect(record()).not.toHaveProperty('credentialId')
    open()
    await settle()
    expect(s.services.saveFirstTip).toHaveBeenCalledTimes(1)
    expect(record()).toMatchObject({
      articleId: 'a1',
      user: 'reader-1',
      credentialId: 'cred-1',
      // Nothing is opened on the network: a start from here asks for that.
      unopened: true,
      amount: { cents: 100 },
    })
    // From the ask on, the server says whether it is saved, by its request.
    const [asked] = vi.mocked(s.services.saveFirstTip!).mock.calls[0]!
    expect(record()).toMatchObject({ saving: asked.tip.requestId })
    // No gift was asked for that may still land.
    expect(record()).not.toHaveProperty('askedAt')
    expect(record()).not.toHaveProperty('saved')
    answer({ ok: true, endsAt: ENDS })
    await settle()
    expect(record()).toMatchObject({
      user: 'reader-1',
      saved: { endsAt: ENDS },
    })
  })

  it('a gift instead: its record says nothing of an account still to be opened', async () => {
    let answer!: (value: GiftResult) => void
    const s = setup(
      {
        grantGift: vi.fn(
          () => new Promise<GiftResult>((resolve) => (answer = resolve))
        ),
      },
      GRANT
    )
    await pressed(s)
    expect(s.services.grantGift).toHaveBeenCalledTimes(1)
    const record = JSON.parse(
      localStorage.getItem('qt:first-tip:started') ?? 'null'
    )
    expect(record).toMatchObject({ user: 'reader-1', credentialId: 'cred-1' })
    expect(record).not.toHaveProperty('unopened')
    answer({ ok: true })
    await settle()
  })

  it('says that it is being saved, and later that the reader can go on, never that it is sent', async () => {
    let answer!: (value: SaveResult) => void
    const s = setup({
      saveFirstTip: () => new Promise((resolve) => (answer = resolve)),
    })
    await pressed(s)
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      words: savedWords.saving,
      detail: '',
    })
    s.due(SLOW_AFTER_MS)
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      words: savedWords.saving,
      detail: savedWords.savingSlow,
    })
    expect(Object.values(words)).not.toContain(
      (firstTip.get() as { detail?: string }).detail
    )
    answer({ ok: true, endsAt: ENDS })
    await settle()
    expect(firstTip.get().phase).toBe('saved')
  })

  it('a press on the bar opens the sheet first: what is saved is said before the passkey', async () => {
    const s = setup()
    await s.flow.arm()
    await settle()
    expect(s.flow.pressNow(intent)).toBe(false)
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    // The same bar, when a gift can be given, asks at once.
    const t = setup({}, GRANT)
    await t.flow.arm()
    await settle()
    expect(t.flow.pressNow(intent)).toBe(true)
  })

  it('never more than can be saved', async () => {
    const s = await pressed(setup(), tip(200))
    expect(s.flow.firstTipLimit()).toEqual(one)
    expect(s.flow.offer()).toMatchObject(SAVE)
    expect(s.calls).toEqual([])
  })

  it('the next press after a saved tip starts afresh', async () => {
    const s = await pressed(setup())
    s.flow.open(tip(50, 'a2'))
    await settle()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    expect(s.flow.offer()).toMatchObject(SAVE)
  })
})

describe('an answer to the ask to save', () => {
  it('none: it may be saved, and Try again asks for the same tip', async () => {
    const s = await saving({ ok: 'unknown' }, { ok: true, endsAt: ENDS })
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'network' })
    expect(firstTip.get().phase).toBe('refused')
    expect(s.ui.open).toHaveBeenCalledWith(intent)
    s.flow.retry()
    await settle()
    expect(s.calls.filter((c) => c === 'createPasskey')).toHaveLength(1)
    expect(s.asks).toHaveLength(2)
    expect(s.asks[1]!.tip).toEqual(s.asks[0]!.tip)
    expect(firstTip.get()).toMatchObject({
      phase: 'saved',
      id: s.asks[0]!.tip.requestId,
    })
  })

  const record = () =>
    JSON.parse(localStorage.getItem('qt:first-tip:started') ?? 'null')

  it.each<[string, SaveResult | Error]>([
    ['none', { ok: 'unknown' }],
    ['a failure on the way', new Error('chunk')],
  ])(
    '%s: the page’s note stays, so a reload asks the server',
    async (_name, answer) => {
      const s = await saving(answer)
      expect(record()).toMatchObject({
        user: 'reader-1',
        credentialId: 'cred-1',
        unopened: true,
        // Under the request the server was asked with, and its own age.
        saving: s.asks[0]!.tip.requestId,
        savingSince: expect.any(Number),
      })
      expect(firstTip.get()).toMatchObject({
        phase: 'refused',
        unanswered: true,
      })
    }
  )

  it('a refusal: the note goes, there is nothing to ask', async () => {
    await saving({ ok: false, reason: 'save-limit' })
    expect(firstTip.get()).not.toHaveProperty('unanswered')
    expect(record()).toBeNull()
  })

  it('a failure on the way counts as none', async () => {
    const s = await saving(new Error('chunk'), new Error('chunk'))
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'network' })
    const { savingSince } = record()
    expect(Math.abs(savingSince - s.asks[0]!.pressedAt)).toBeLessThan(1_000)
    vi.setSystemTime(Date.now() + 5_000)
    s.flow.retry()
    await settle()
    const [one, two] = s.asks
    expect(two!.tip.requestId).toBe(one!.tip.requestId)
    // The note says when that request was made, not when it was asked again.
    expect(record()).toMatchObject({
      saving: one!.tip.requestId,
      savingSince,
    })
  })

  it.each([
    'save-closed',
    'save-limit',
    'already-saved',
    'not-first',
    'article',
    'price',
    'device',
    'key-unprotected',
    'not-passkey',
  ] as const)('%s: said, and a later press is a new tip', async (reason) => {
    const s = await saving({ ok: false, reason }, { ok: true, endsAt: ENDS })
    expect(s.flow.get()).toEqual({ name: 'refused', reason })
    expect(s.seen).toEqual(['opening', 'refused'])
    s.flow.retry()
    await settle()
    expect(s.asks[1]!.tip.requestId).not.toBe(s.asks[0]!.tip.requestId)
  })

  it('a sign-in asked for: one passkey sign-in, then the same tip', async () => {
    const s = await saving(
      { ok: false, reason: 'sign-in-again' },
      { ok: true, endsAt: ENDS }
    )
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'sign-in-again' })
    // The challenge of its prompt, asked for before the tap.
    expect(vi.mocked(s.services.readySignIn!).mock.calls).toEqual([['cred-1']])
    expect(s.flow.canSignInAgain()).toBe(true)
    s.flow.retry()
    await settle()
    expect(s.calls).toEqual([
      'createPasskey',
      'openAccount',
      'save',
      'signIn',
      'save',
    ])
    expect(s.asks[1]!.tip).toEqual(s.asks[0]!.tip)
    expect(firstTip.get().phase).toBe('saved')
  })

  it('its minutes were over: asked for once more as a new tip, and only once', async () => {
    const s = await saving({ ok: 'lapsed' }, { ok: true, endsAt: ENDS })
    expect(s.asks).toHaveLength(2)
    const [one, two] = s.asks.map(({ tip }) => tip)
    expect(two!.requestId).not.toBe(one!.requestId)
    // It names the one that nobody signed: that one can never be saved too.
    expect(two).toMatchObject({
      press: { first: one!.press!.id },
      replaces: one!.requestId,
    })
    expect(two!.press!.id).not.toBe(one!.press!.id)
    expect(firstTip.get()).toMatchObject({
      phase: 'saved',
      id: s.asks[1]!.tip.requestId,
    })
    const t = await saving({ ok: 'lapsed' })
    expect(t.asks).toHaveLength(2)
    expect(t.flow.get()).toEqual({ name: 'refused', reason: 'save-closed' })
  })

  it('its id is an old one: the same press asks once more under the present number, and only once', async () => {
    const old = { ok: 'old-id', tipRevision: `${'h'.repeat(16)}:4` } as const
    const s = await saving(old, { ok: true, endsAt: ENDS })
    expect(s.asks).toHaveLength(2)
    const [one, two] = s.asks.map(({ tip }) => tip)
    expect(two!.requestId).toMatch(/^h{16}-[0-9a-f-]{36}$/)
    expect(two!.press).toEqual(one!.press)
    expect(two!.replaces).toBe(one!.requestId)
    expect(firstTip.get()).toMatchObject({
      phase: 'saved',
      id: two!.requestId,
    })
    const t = await saving(old)
    expect(t.asks).toHaveLength(2)
    expect(t.flow.get()).toEqual({ name: 'refused', reason: 'save-closed' })
    // Nothing of it is saved: a reload has nothing to ask for.
    expect(record()).toBeNull()
  })

  it('refused as closed: said, with the account kept; nothing asks again by itself, and the next press is a new request', async () => {
    const s = await saving(
      { ok: false, reason: 'save-closed' },
      { ok: true, endsAt: ENDS }
    )
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'save-closed' })
    expect(words.refused['save-closed']).toBe(
      'Quilltip cannot save a tip right now. Nothing was sent.'
    )
    for (let n = 0; n < 5; n++) {
      s.dueAll()
      await settle()
    }
    expect(s.calls).toEqual(['createPasskey', 'openAccount', 'save'])
    s.flow.retry()
    await settle()
    expect(s.calls).toEqual(['createPasskey', 'openAccount', 'save', 'save'])
    expect(s.asks[1]!.tip.requestId).not.toBe(s.asks[0]!.tip.requestId)
    expect(firstTip.get()).toMatchObject({ phase: 'saved' })
  })

  it('dropped on another page meanwhile: said once, as its end', async () => {
    const ended = vi.spyOn(firstTipWriter, 'savedEnded')
    const s = await saving({ ok: 'over', ended: 'dropped' })
    expect(ended.mock.calls).toEqual([
      [
        {
          id: s.asks[0]!.tip.requestId,
          reader: 'reader-1',
          articleId: 'a1',
          about: { amount: '$1', writer: 'Tomás Reyes', title: 'The ledger' },
          why: savedWords.why('dropped'),
        },
      ],
    ])
    expect(s.flow.get()).toEqual({ name: 'away' })
  })

  it('over for any other reason, or sent: the server tells this page, not the press', async () => {
    for (const answer of [
      { ok: 'over' },
      { ok: 'over', ended: 'price' },
    ] as SaveResult[]) {
      const ended = vi.spyOn(firstTipWriter, 'savedEnded')
      const s = await saving(answer)
      expect(firstTip.get()).toEqual({ phase: 'idle' })
      expect(ended).not.toHaveBeenCalled()
      expect(s.seen).not.toContain('saved')
      ended.mockRestore()
    }
  })
})

describe('before the ask', () => {
  it('the account did not open: said as for any first tip, and nothing is asked', async () => {
    const s = await pressed(
      setup({
        openAccount: vi.fn(async () => {
          throw new NewcomerError('network')
        }),
      })
    )
    expect(s.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    expect(s.asks).toEqual([])
  })

  it('this browser keeps no key: said, and nothing is asked', async () => {
    const s = await pressed(
      setup({
        deviceKey: vi.fn(async () => ({ publicKey: 'dev', extractable: true })),
      })
    )
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'device' })
    expect(s.asks).toEqual([])
  })

  it('no answer at the key step: not saved, for certain', async () => {
    const s = await pressed(
      setup({
        deviceKey: vi.fn(async () => {
          throw new NewcomerError('network')
        }),
      })
    )
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'unanswered' })
    expect(s.asks).toEqual([])
  })

  it('a server page with no way to save: closed, and no gift is asked for', async () => {
    const s = await pressed(setup({ saveFirstTip: undefined }))
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'save-closed' })
    expect(s.calls).toEqual(['createPasskey', 'openAccount'])
  })
})

describe('the reader changes while the tip is being saved', () => {
  const during = async (change: (s: ReturnType<typeof setup>) => void) => {
    let answer!: (value: SaveResult) => void
    const s = setup({
      saveFirstTip: () => new Promise((resolve) => (answer = resolve)),
    })
    await pressed(s)
    change(s)
    return { s, answer }
  }

  it('another reader is signed in here: never shown to them as theirs', async () => {
    const { s, answer } = await during((x) => x.as('reader-2'))
    answer({ ok: true, endsAt: ENDS })
    await settle()
    expect(s.seen).not.toContain('saved')
    expect(firstTip.get()).toEqual({ phase: 'idle' })
  })

  it("the server refuses it as another account's: the run ends as a changed reader, and asks for nothing more", async () => {
    const s = await saving({ ok: false, reason: 'reader-changed' })
    s.dueAll()
    await settle()
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'reader-changed' })
    expect(s.seen).not.toContain('saved')
    expect(s.calls).toEqual(['createPasskey', 'openAccount', 'save'])
    // As at a sign-out: what this browser kept for that reader goes, and the
    // next press is a new one.
    expect(s.services.forgetGiftKey).toHaveBeenCalledWith({
      reader: 'reader-1',
    })
    // The sheet that opens to say so, read and closed.
    s.flow.open(intent)
    s.flow.dismiss()
    s.flow.open(intent)
    await settle()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
  })

  it('signed out, and no answer: the sign-in is offered, nothing is said to be saved', async () => {
    const { s, answer } = await during((x) => x.as(null))
    answer({ ok: 'unknown' })
    await settle()
    expect(s.flow.get()).toEqual({
      name: 'refused',
      reason: 'sign-in-again',
      why: 'signed-out',
    })
  })

  it.each([
    ['tip is being saved', SAVE],
    ['gift is asked for', GRANT],
  ])(
    'a sign-out here while the %s: what the run waits for ends too',
    async (_name, offer) => {
      let signal: AbortSignal | undefined
      const ask = (input: { signal?: AbortSignal }) => {
        signal = input.signal
        return new Promise<never>(() => {})
      }
      const s = setup({ saveFirstTip: ask, grantGift: ask }, offer)
      await pressed(s)
      expect(signal!.aborted).toBe(false)
      s.flow.stop()
      expect(signal!.aborted).toBe(true)
    }
  )

  it('a sign-out here ends the run: its late answer is nobody’s', async () => {
    const { s, answer } = await during((x) => x.flow.stop())
    answer({ ok: true, endsAt: ENDS })
    await settle()
    expect(firstTip.get()).toEqual({ phase: 'idle' })
    expect(s.flow.get()).toEqual({ name: 'preparing' })
  })
})

describe('the price changed since the press', () => {
  const offerNow = (next: Offer | null | Error) =>
    vi.fn(async () => {
      if (next instanceof Error) throw next
      return next
    })

  it('cheap again as it was to be saved: the gift is offered, and its account is opened first', async () => {
    const s = setup({ offerNow: offerNow(GRANT) })
    s.answers.splice(0, 1, { ok: false, reason: 'save-closed' })
    await pressed(s)
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'save-closed' })
    expect(s.services.offerNow).toHaveBeenCalledWith('reader-1')
    expect(s.flow.offer()).toEqual(GRANT)
    // Nothing goes before the reader's own press.
    expect(s.calls).not.toContain('grantGift')
    s.flow.retry()
    await settle()
    expect(s.calls).toEqual([
      'createPasskey',
      'openAccount',
      'save',
      'retryAccount',
      'grantGift',
    ])
    expect(firstTip.get().phase).toBe('ready')
  })

  it('no account waits for a deploy, or the ask fails: the gift is asked for all the same', async () => {
    for (const retryAccount of [
      async () => false,
      async () => {
        throw new Error('offline')
      },
      undefined,
    ]) {
      const s = setup({ offerNow: offerNow(GRANT), retryAccount })
      s.answers.splice(0, 1, { ok: false, reason: 'save-closed' })
      await pressed(s)
      s.flow.retry()
      await settle()
      expect(s.calls.at(-1)).toBe('grantGift')
      firstTipWriter.set({ phase: 'idle' })
    }
  })

  it.each(['fee', 'account-fee'] as const)(
    'too expensive for the gift by now (%s): the same tip can be saved, with no second passkey',
    async (reason) => {
      const s = setup({ offerNow: offerNow(SAVE) }, GRANT)
      s.gifts.splice(0, 1, { ok: false, reason, savesTips: true })
      await pressed(s)
      expect(s.flow.get()).toEqual({ name: 'refused', reason })
      expect(s.flow.offer()).toEqual(SAVE)
      expect(s.calls).not.toContain('save')
      s.flow.retry()
      await settle()
      expect(s.calls).toEqual([
        'createPasskey',
        'openAccount',
        'grantGift',
        'save',
      ])
      expect(firstTip.get().phase).toBe('saved')
    }
  )

  it.each([
    ['cannot be read', new Error('offline'), intent],
    ['is not known', null, intent],
    ['is none', NONE, intent],
    ['is the same', GRANT, intent],
    ['is for less than this tip', SAVE, tip(200)],
  ])('the offer now %s: the refusal stands as it was', async (...it) => {
    const [, next, pressedTip] = it
    const s = setup({ offerNow: offerNow(next) }, GRANT)
    s.gifts.splice(0, 1, { ok: false, reason: 'fee', savesTips: true })
    await pressed(s, pressedTip)
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'fee' })
    expect(s.flow.offer()).toEqual(GRANT)
  })

  it('no answer in time: the refusal is said without it', async () => {
    const s = setup({ offerNow: () => new Promise(() => {}) }, GRANT)
    s.gifts.splice(0, 1, { ok: false, reason: 'fee', savesTips: true })
    await pressed(s)
    expect(s.flow.get()).toEqual({ name: 'away' })
    s.due(OFFER_AGAIN_MS)
    await settle()
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'fee' })
  })

  it.each(['fee', 'account-fee'] as const)(
    'too expensive (%s) where no tip is saved: said at once, and no offer is read',
    async (reason) => {
      const asked = vi.fn(() => new Promise<never>(() => {}))
      const s = setup({ offerNow: asked }, GRANT)
      s.gifts.splice(0, 1, { ok: false, reason })
      await pressed(s)
      expect(s.flow.get()).toEqual({ name: 'refused', reason })
      expect(asked).not.toHaveBeenCalled()
    }
  )

  it('any other refusal of a gift reads no offer', async () => {
    const s = setup({ offerNow: offerNow(SAVE) }, GRANT)
    s.gifts.splice(0, 1, { ok: false, reason: 'elsewhere' })
    await pressed(s)
    expect(s.services.offerNow).not.toHaveBeenCalled()
  })

  it('a press held under one promise is not carried out under the other', async () => {
    for (const [early, now] of [
      [GRANT, SAVE],
      [SAVE, GRANT],
    ] as const) {
      let arrive!: () => void
      const s = setup({
        prepare: vi.fn(async (onOffer?: (offer: Offer) => void) => {
          onOffer?.(early)
          await new Promise<void>((resolve) => (arrive = resolve))
          return { create: 'challenge', ...now }
        }),
      })
      s.flow.open(intent)
      await settle()
      s.flow.create()
      expect(s.flow.get()).toEqual({ name: 'preparing', held: true })
      arrive()
      await settle()
      expect(s.flow.get()).toEqual({ name: 'start', note: 'tap-again' })
      expect(s.calls).toEqual([])
      s.flow.create()
      await settle()
      expect(s.calls).toContain(now.mode === 'save' ? 'save' : 'grantGift')
      firstTipWriter.set({ phase: 'idle' })
    }
  })
})

describe('the start offered again after a tip that was not sent', () => {
  const start = async (offer: Offer, afterSaved: boolean) => {
    vi.spyOn(firstTipWriter, 'unaskedCredential').mockReturnValue({
      credentialId: 'cred-1',
      user: 'reader-1',
      ...(afterSaved ? { afterSaved } : {}),
    })
    const s = setup({}, offer)
    s.as('reader-1')
    s.flow.open(intent, { signedIn: true, payTo: 'GWRITER' })
    await settle()
    s.flow.create()
    await settle()
    return s
  }

  it('the network is cheap: the account is opened first, then the gift', async () => {
    const s = await start(GRANT, true)
    expect(s.calls).toEqual(['retryAccount', 'grantGift'])
  })

  it('any other signed-in start asks for the gift alone', async () => {
    const s = await start(GRANT, false)
    expect(s.calls).toEqual(['grantGift'])
  })

  /** What the bar says of the tip under way, each change once. */
  const barSays = () => {
    const list: string[] = []
    ends.push(
      firstTip.subscribe(() => {
        const state = firstTip.get()
        const detail = 'detail' in state ? state.detail : undefined
        if (detail && detail !== list.at(-1)) list.push(detail)
      })
    )
    return list
  }

  it.each([
    ['may not be open', true, words.opening],
    ['is open', false, words.money],
  ] as const)(
    'an account that %s: the bar says first what is under way',
    async (_account, afterSaved, first) => {
      const list = barSays()
      await start(GRANT, afterSaved)
      expect(list).toEqual([first, words.moneyReady])
    }
  )

  it('"Try again" for an account that did not open: the bar says that it opens', async () => {
    const s = setup({}, GRANT)
    s.as('reader-1')
    s.gifts.splice(0, 1, { ok: false, reason: 'account-failed' }, { ok: true })
    s.flow.open(intent, { signedIn: true, payTo: 'GWRITER' })
    await settle()
    s.flow.create()
    await settle()
    expect(s.flow.get()).toMatchObject({ reason: 'account-failed' })
    const list = barSays()
    s.flow.retry()
    await settle()
    expect(s.calls).toEqual(['grantGift', 'retryAccount', 'grantGift'])
    expect(list).toEqual([words.opening, words.moneyReady])
  })

  it.each([
    'connection-limit',
    'rate-limited',
    'run-out',
    'had-today',
    'empty',
    'paused',
    'price',
    'refused',
  ] as const)(
    'refused for now (%s): nothing is asked for until the next press, and that press sends its own tip only',
    async (reason) => {
      vi.spyOn(firstTipWriter, 'unaskedCredential').mockReturnValue({
        credentialId: 'cred-1',
        user: 'reader-1',
      })
      const s = setup({}, GRANT)
      s.as('reader-1')
      const limit = {
        ok: false,
        reason,
        ...(reason === 'connection-limit' ? { resetAt: ENDS } : {}),
      } as const
      s.gifts.splice(0, 1, limit, limit, { ok: true })
      const ready: unknown[] = []
      ends.push(
        firstTip.subscribe(() => {
          const state = firstTip.get()
          if (state.phase === 'ready')
            ready.push([state.articleId, state.amount.cents])
        })
      )
      const press = async (next: TipIntent) => {
        s.flow.open(next, { signedIn: true, payTo: 'GWRITER' })
        await settle()
        s.flow.create()
        await settle()
      }
      for (const asked of [1, 2]) {
        await press(intent)
        expect(s.calls).toEqual(Array(asked).fill('grantGift'))
        expect(s.flow.get()).toMatchObject({
          name: 'refused',
          reason,
        })
        expect(s.store.has(LOCK_KEY)).toBe(false)
        // The sheet is closed, and every wait of the page runs out.
        s.flow.dismiss()
        for (let round = 0; round < 3; round++) {
          s.dueAll()
          await settle()
        }
        expect(s.calls).toHaveLength(asked)
      }
      await press(tip(200, 'a2'))
      expect(s.calls).toHaveLength(3)
      expect(ready).toEqual([['a2', 200]])
    }
  )

  it.each([
    // The money may still land for the old press: its own way on is kept.
    ['unanswered', { ok: 'pending' }, true],
    ['retry-later', { ok: false, reason: 'retry-later' }, true],
    // Refused for now, and the press comes from a start that is not theirs.
    ['connection-limit', { ok: false, reason: 'connection-limit' }, false],
  ] as const)(
    'refused (%s), then a press that starts nothing new: the refusal stays, and nothing is asked for',
    async (reason, answer, signedIn) => {
      vi.spyOn(firstTipWriter, 'unaskedCredential').mockReturnValue({
        credentialId: 'cred-1',
        user: 'reader-1',
      })
      const s = setup({ grantGift: vi.fn(async () => answer) }, GRANT)
      s.as('reader-1')
      s.flow.open(intent, { signedIn: true, payTo: 'GWRITER' })
      await settle()
      s.flow.create()
      await settle()
      let now = Date.now()
      vi.spyOn(Date, 'now').mockImplementation(() => now)
      for (let round = 0; round < 60 && s.flow.get().name === 'away'; round++) {
        now += 10_000
        s.dueAll()
        await settle()
      }
      expect(s.flow.get()).toMatchObject({ name: 'refused', reason })
      const asked = vi.mocked(s.services.grantGift).mock.calls.length
      s.flow.dismiss()
      s.flow.open(tip(200, 'a2'), { signedIn, payTo: 'GWRITER' })
      await settle()
      expect(s.flow.get()).toMatchObject({ name: 'refused', reason })
      expect(s.services.grantGift).toHaveBeenCalledTimes(asked)
    }
  )

  it('still too expensive: a new tip is saved, with no passkey made', async () => {
    const s = await start(SAVE, true)
    expect(s.calls).toEqual(['save'])
    expect(s.asks[0]!.reader).toBe('reader-1')
    expect(firstTip.get()).toMatchObject({ phase: 'saved', reader: 'reader-1' })
  })
})
