// @vitest-environment happy-dom
/**
 * A page that was put away and came back ("Back"), with a first tip under way
 * at each step. The flow that worked on it is ended for good: an answer that
 * comes later asks for nothing, sends nothing and writes nothing over what
 * the page says now. The page says of the tip what a reloaded page says, and
 * the next press makes one tip.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { pageLoad } from '@/lib/payments/pageLoad'
import { paymentsStore } from '@/lib/payments/store'
import { FIRST_TIP_SHEET, firstTip, firstTipWriter } from '@/shell/firstTip'
import { hearSavedTip, type SavedTipAnswer } from '@/shell/savedTip'
import { sheetStack } from '@/shell/sheetStack'
import type { TipIntent } from '@/components/newcomer/flow'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import {
  NewcomerError,
  type NewcomerServices,
  type OpenedAccount,
} from '@/components/newcomer/services'
import { writeToken } from '../payments/sessionToken'

const toasts = vi.hoisted(() => [] as { title: string }[])
vi.mock('@/system/toast', () => ({
  showToast: (toast: { title: string }) => void toasts.push(toast),
}))

const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'Line one.', startOffset: 0, endOffset: 9 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
}) as TipIntent
const gift = { cents: 500, display: '$5.00', short: '$5' }

const STEPS = [
  'createPasskey',
  'openAccount',
  'deviceKey',
  'grantGift',
] as const
type Step = (typeof STEPS)[number] | 'registerGiftKey'

/** Every service answers at once, but the one that is held back. */
function rig(held: Step | null, over: Partial<NewcomerServices> = {}) {
  let back = held
  let go: () => void = () => {}
  const calls: string[] = []
  const answer =
    <T>(name: Step, value: () => T, before?: (input: never) => void) =>
    async (input: never) => {
      calls.push(name)
      before?.(input)
      if (back === name)
        await new Promise<void>((resolve) => {
          go = resolve
        })
      return value()
    }
  const services = {
    support: () => 'yes' as const,
    prepare: async () => ({ create: 'c-1', mode: 'grant', gift, perTip: gift }),
    notePress: async () => 0.12,
    createPasskey: answer('createPasskey', () => ({ passkey: 'pk' })),
    openAccount: answer('openAccount', () => {
      writeToken('reader-1|s1')
      paymentsStore.readSession()
      return { account: 'acct', user: 'reader-1' }
    }),
    deviceKey: answer('deviceKey', () => ({
      publicKey: 'dev-1',
      extractable: false,
    })),
    grantGift: answer(
      'grantGift',
      () => ({ ok: true }),
      (input: { sent?: () => void }) => input.sent?.()
    ),
    registerGiftKey: answer('registerGiftKey', () => ({ ok: true })),
    giftKey: async () => ({ held: false }),
    account: () => 'acct',
    forgetGiftKey: async () => {},
    ...over,
  } as unknown as NewcomerServices
  return {
    flow: pageFlow(services),
    calls,
    late: () => go(),
    /** From now on every service answers at once. */
    well: () => {
      back = null
    },
  }
}

const settle = () => vi.advanceTimersByTimeAsync(0)
const away = () =>
  window.dispatchEvent(
    Object.assign(new Event('pagehide'), { persisted: true })
  )
const back = () =>
  window.dispatchEvent(
    Object.assign(new Event('pageshow'), { persisted: true })
  )
const record = () => localStorage.getItem('qt:first-tip:started')
const sheetOpen = () => sheetStack.isOpen(FIRST_TIP_SHEET)

/** The sheet, its button, and the run up to the step that is held back. */
async function press(r: ReturnType<typeof rig>) {
  sheetStack.open(FIRST_TIP_SHEET, { intent })
  r.flow.open(intent)
  await settle()
  r.flow.create()
  await settle()
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline')
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: undefined,
  })
  localStorage.clear()
  writeToken(null)
  paymentsStore.readSession()
  firstTipWriter.set({ phase: 'idle' })
})
afterEach(() => {
  if (pageLoad.away()) back()
  resetPageFlow()
  sheetStack.closeAll()
  firstTipWriter.set({ phase: 'idle' })
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
  delete (navigator as { locks?: unknown }).locks
})

describe('a first tip under way when its page is put away', () => {
  it('stays on its page: the late answer brings the tip', async () => {
    for (const step of STEPS) {
      const r = rig(step)
      await press(r)
      expect(r.calls.at(-1)).toBe(step)
      r.late()
      await settle()
      await settle()
      expect(firstTip.get().phase).toBe('ready')
      resetPageFlow()
      firstTipWriter.set({ phase: 'idle' })
      localStorage.clear()
      writeToken(null)
      paymentsStore.readSession()
    }
  })

  describe.each(['the answer comes after it', 'the answer comes before it'])(
    'Back, and %s',
    (when) => {
      it.each(STEPS)(
        '%s: nothing goes on, the page says what is true, and the next press makes one tip',
        async (step) => {
          const r = rig(step)
          await press(r)
          const asked = r.calls.length
          const seen: string[] = []
          const stop = firstTip.subscribe(() => seen.push(firstTip.get().phase))
          away()
          if (when === 'the answer comes before it') r.late()
          await settle()
          const whileAway = { sheet: sheetOpen(), said: [...seen] }
          back()
          await settle()
          const said = firstTip.get()
          if (when === 'the answer comes after it') r.late()
          await settle()
          await vi.advanceTimersByTimeAsync(1_000)
          // Nothing is told while nobody looks. The sheet stands until the
          // page is back; from the account on, the bar shows the wait.
          expect(whileAway).toEqual({
            sheet: step === 'createPasskey',
            said: [],
          })
          expect(r.calls.length).toBe(asked)
          expect(seen).not.toContain('ready')
          expect(sheetOpen()).toBe(false)
          // Before the account there is no record: the bar offers the tip.
          if (step === 'createPasskey') expect(said).toEqual({ phase: 'idle' })
          else
            expect(said).toMatchObject({
              phase: 'refused',
              notSent: true,
              unconfirmed: true,
            })
          // The late account signs its reader in: the words for the reader who
          // was signed out go, and the bar offers the tip.
          expect(firstTip.get()).toEqual(
            step === 'openAccount' && when === 'the answer comes after it'
              ? { phase: 'idle' }
              : said
          )

          r.well()
          firstTipWriter.set({ phase: 'idle' })
          await press(r)
          await settle()
          expect(firstTip.get().phase).toBe('ready')
          expect(seen.filter((phase) => phase === 'ready').length).toBe(1)
          stop()
        }
      )
    }
  )

  it('put away twice in one moment: as once', async () => {
    const r = rig('grantGift')
    await press(r)
    const asked = r.calls.length
    away()
    back()
    away()
    back()
    r.late()
    await settle()
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
    expect(r.calls.length).toBe(asked)
    expect(sheetOpen()).toBe(false)
  })

  it('the next press before the late account came: an account of its own passkey, one tip', async () => {
    const r = rig('openAccount')
    await press(r)
    away()
    back()
    const late = r.late
    r.well()
    firstTipWriter.set({ phase: 'idle' })
    const from = r.calls.length
    const seen: string[] = []
    const stop = firstTip.subscribe(() => seen.push(firstTip.get().phase))
    await press(r)
    await settle()
    expect(r.calls.slice(from)).toEqual([
      'createPasskey',
      'openAccount',
      'deviceKey',
      'grantGift',
    ])
    expect(firstTip.get().phase).toBe('ready')
    late()
    await settle()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(r.calls.length).toBe(from + 4)
    expect(seen.filter((phase) => phase === 'ready').length).toBe(1)
    stop()
  })

  it('the account came late, then a press: the new passkey opens its own account', async () => {
    const r = rig('openAccount')
    await press(r)
    away()
    back()
    r.late()
    await settle()
    r.well()
    writeToken(null)
    paymentsStore.readSession()
    const from = r.calls.length
    await press(r)
    await settle()
    expect(r.calls.slice(from)).toContain('openAccount')
    expect(firstTip.get().phase).toBe('ready')
  })

  it('Quilltip holds the tip already: it is not let go', async () => {
    const releaseHeld = vi.fn(async () => 'released' as const)
    const held = { requestId: 'req-1', endsAt: Date.now() + 600_000 }
    const r = rig('grantGift', {
      holdFirstTip: async (input) => {
        input.onHold?.(held)
        return held as never
      },
      heldEnd: () => new Promise(() => {}),
      releaseHeld,
    })
    await press(r)
    expect(r.calls.at(-1)).toBe('grantGift')
    away()
    await settle()
    back()
    r.late()
    await settle()
    expect(releaseHeld).not.toHaveBeenCalled()
    expect(firstTip.get().phase).not.toBe('refused')
  })

  describe('a passkey sign-in of its sheet, answered after Back', () => {
    /** The account's answer was lost twice: "Try again" signs in. */
    async function signingIn(elsewhere: boolean) {
      let sign: (opened: OpenedAccount) => void = () => {}
      const pending = () =>
        new Promise<OpenedAccount>((resolve) => {
          sign = resolve
        })
      const r = rig(null, {
        openAccount: async () => {
          throw new NewcomerError('network')
        },
        signInWithPasskey: elsewhere
          ? async () => {
              throw new NewcomerError('account-elsewhere')
            }
          : pending,
        signInAnyPasskey: pending,
      })
      await press(r)
      r.flow.retry()
      await settle()
      r.flow.retry()
      await settle()
      if (elsewhere) {
        expect(r.flow.get().name).toBe('account-elsewhere')
        r.flow.signInHere()
        await settle()
      }
      expect(r.flow.get().name).toBe('prompting')
      return {
        ...r,
        answer: async () => {
          writeToken('reader-1|s1')
          paymentsStore.readSession()
          sign({ account: 'acct', user: 'reader-1' })
          await settle()
          await settle()
        },
      }
    }

    it.each([
      ['with this passkey', false],
      ['with a passkey from another device', true],
    ])('%s: no gift is asked for, and no tip', async (_name, elsewhere) => {
      const stays = await signingIn(elsewhere)
      await stays.answer()
      expect(stays.calls).toContain('grantGift')
      expect(firstTip.get().phase).toBe('ready')
      resetPageFlow()
      firstTipWriter.set({ phase: 'idle' })
      localStorage.clear()
      writeToken(null)
      paymentsStore.readSession()

      const left = await signingIn(elsewhere)
      away()
      back()
      await left.answer()
      expect(left.calls).not.toContain('grantGift')
      expect(firstTip.get().phase).not.toBe('ready')
      expect(left.flow.get().name).toBe('preparing')
    })
  })

  it('nothing pressed yet: the sheet stays as it was, ready for its press', async () => {
    const r = rig(null)
    sheetStack.open(FIRST_TIP_SHEET, { intent })
    r.flow.open(intent)
    await settle()
    const before = r.flow.get()
    away()
    back()
    await settle()
    expect(r.flow.get()).toEqual(before)
    expect(sheetOpen()).toBe(true)
    r.flow.create()
    await settle()
    await settle()
    expect(firstTip.get().phase).toBe('ready')
  })

  it('the tab lock is free again: another tab may start', async () => {
    const r = rig('grantGift')
    await press(r)
    away()
    const lock = localStorage.getItem('quilltip:first-tip-lock')
    back()
    expect(lock).toBeNull()
    expect(r.flow.leave()).toBeNull()
  })
})

describe('a first tip that is saved for later', () => {
  const DAY = 24 * 3_600_000
  type Tip = Exclude<NonNullable<SavedTipAnswer>, { state: 'again' }>
  /** The reader's page while the network costs too much: the press saves. */
  function saving() {
    let go: () => void = () => {}
    const asked: string[] = []
    const r = rig(null, {
      prepare: async () =>
        ({
          create: 'c-1',
          mode: 'save',
          gift,
          perTip: gift,
          days: 7,
        }) as never,
      saveFirstTip: async ({ tip }) => {
        asked.push(tip.requestId)
        await new Promise<void>((resolve) => (go = resolve))
        return { ok: true, endsAt: Date.now() + 7 * DAY } as never
      },
    })
    return { ...r, asked, saved: () => go() }
  }
  /** What the server answers when a page asks it to close the save. */
  function closes(answer: unknown) {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const { path, args } = JSON.parse(init.body) as {
        path: string
        args: [{ requestId: string }]
      }
      if (path !== 'savedTips:release') throw new Error('offline')
      asked.push(args[0].requestId)
      return new Response(JSON.stringify({ status: 'success', value: answer }))
    })
    return asked
  }
  const word = (requestId: string, more: Partial<Tip> = {}): Tip => ({
    requestId,
    state: 'saved',
    articleId: 'a1',
    path: '/tomas/ledger',
    title: 'The ledger',
    writer: 'Tomás Reyes',
    highlight: null,
    amountCents: 100,
    endsAt: Date.now() + 7 * DAY,
    reader: 'reader-1',
    here: true,
    ...more,
  })
  beforeEach(() => {
    toasts.length = 0
  })

  it.each([
    [
      'ended',
      { state: 'ended' as const, reason: 'expired' },
      { phase: 'refused', notSent: true },
    ],
    [
      'was sent',
      { state: 'sent' as const, sentAt: Date.now() },
      { phase: 'idle' },
    ],
  ])(
    'saved before Back: it stays, and the server’s word that it %s is said once',
    async (_name, last, now) => {
      const r = saving()
      await press(r)
      r.saved()
      await settle()
      const shown = firstTip.get()
      expect(shown).toMatchObject({ phase: 'saved', id: r.asked[0] })
      away()
      await settle()
      back()
      await settle()
      expect(firstTip.get()).toEqual(shown)
      hearSavedTip(word(r.asked[0]!))
      expect(firstTip.get()).toMatchObject({ phase: 'saved' })
      const seen: string[] = []
      const stop = firstTip.subscribe(() => seen.push(firstTip.get().phase))
      hearSavedTip(word(r.asked[0]!, last))
      hearSavedTip(word(r.asked[0]!, last))
      expect(firstTip.get()).toMatchObject(now)
      expect(seen).toEqual([now.phase])
      // No article bar is here: the page's notice says it.
      expect(toasts.length).toBe(1)
      stop()
    }
  )

  it('Back while it is being saved: the server closes that request, and a late "saved" is not taken', async () => {
    const closed = closes('none')
    const r = saving()
    await press(r)
    expect(r.asked.length).toBe(1)
    const seen: string[] = []
    const stop = firstTip.subscribe(() => seen.push(firstTip.get().phase))
    away()
    await settle()
    expect(closed).toEqual([])
    back()
    await settle()
    r.saved()
    await settle()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(closed).toEqual(r.asked)
    expect(firstTip.get()).toMatchObject({
      phase: 'refused',
      notSent: true,
      unsaved: true,
    })
    expect(seen).not.toContain('saved')
    expect(r.asked.length).toBe(1)
    stop()
  })

  it('Back while it is being saved, and it was signed first: "Checking" until the server tells of it, then saved', async () => {
    const closed = closes('signed')
    const r = saving()
    await press(r)
    away()
    back()
    await settle()
    r.saved()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      words: 'Checking',
    })
    expect(new Set(closed)).toEqual(new Set(r.asked))
    hearSavedTip(word(r.asked[0]!))
    expect(firstTip.get()).toMatchObject({ phase: 'saved', id: r.asked[0] })
    hearSavedTip(word(r.asked[0]!, { state: 'ended', reason: 'expired' }))
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
  })

  it('Back again while the page asks: one question at a time, as with one Back', async () => {
    const askedIn = async (times: number) => {
      const closed = closes('signed')
      const r = saving()
      await press(r)
      for (let n = 0; n < times; n++) {
        away()
        back()
      }
      await settle()
      await vi.advanceTimersByTimeAsync(30_000)
      hearSavedTip(word(r.asked[0]!))
      firstTipWriter.set({ phase: 'idle' })
      resetPageFlow()
      localStorage.clear()
      writeToken(null)
      paymentsStore.readSession()
      return closed.length
    }
    const once = await askedIn(1)
    expect(once).toBeGreaterThan(5)
    expect(await askedIn(3)).toBe(once)
  })
})

describe('the tip in the bar when its page comes back', () => {
  // An id is never used again, as in the flow.
  let runs = 0
  const tipOf = (id: string) => ({
    phase: 'opening' as const,
    id,
    articleId: 'a1',
    passage: null,
    amount: { cents: 100, display: '$1.00', short: '$1' },
    detail: 'Opening your account',
  })
  let opening = tipOf('run-0')
  const ready = () =>
    ({ ...opening, phase: 'ready', pressedAt: Date.now() }) as never
  beforeEach(() => {
    opening = tipOf(`run-${++runs}`)
  })

  it('ready, and not taken by the bar yet: not sent, said once, and no bar takes it any more', async () => {
    firstTipWriter.set(opening)
    firstTipWriter.set(ready())
    expect(firstTip.get().phase).toBe('ready')
    away()
    expect(firstTip.get().phase).toBe('ready')
    expect(firstTip.handed(opening.id)).toBe(false)
    back()
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
    expect(firstTip.handed(opening.id)).toBe(false)
    expect(record()).toBeNull()
  })

  it('taken by the bar: the payments code says what became of it', () => {
    firstTipWriter.set(opening)
    firstTipWriter.set(ready())
    expect(firstTip.handed(opening.id)).toBe(true)
    away()
    expect(firstTip.get().phase).toBe('handed')
    back()
    expect(firstTip.get()).toEqual({ phase: 'idle' })
  })

  it('what the code of the earlier load writes of it is not taken', () => {
    firstTipWriter.set(opening)
    away()
    back()
    const said = firstTip.get()
    expect(said).toMatchObject({ phase: 'refused', notSent: true })
    firstTipWriter.set(ready())
    firstTipWriter.set({ ...opening, detail: 'Adding practice money' })
    firstTipWriter.alive(opening.id)
    expect(firstTip.get()).toEqual(said)
    // A new press is a new tip, and it goes its way.
    opening = tipOf('run-next')
    firstTipWriter.set(opening)
    firstTipWriter.set(ready())
    expect(firstTip.handed('run-next')).toBe(true)
  })

  it('pressed longer ago than its practice money can take: still said', () => {
    firstTipWriter.set(opening)
    away()
    vi.setSystemTime(Date.now() + 60 * 60_000)
    back()
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
    expect(record()).toBeNull()
  })

  it('a page that never left says nothing', () => {
    firstTipWriter.set(opening)
    window.dispatchEvent(new Event('pageshow'))
    expect(firstTip.get()).toEqual(opening)
  })

  describe('held by Quilltip, which sends it itself', () => {
    const LIFE = 600_000
    /** What the server says of the hold, and how often it was asked. */
    function server(first: string) {
      const now = { status: first, wait: null as Promise<void> | null }
      const asked: number[] = []
      vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
        const { path } = JSON.parse(init.body) as { path: string }
        if (path !== 'firstTips:state') throw new Error('offline')
        asked.push(Date.now())
        const { status } = now
        await now.wait
        return new Response(
          JSON.stringify({ status: 'success', value: { holdId: 'h1', status } })
        )
      })
      return { now, asked }
    }
    /** Pressed, its account opened, its gift asked for, its tip held. */
    function held() {
      firstTipWriter.set(opening)
      writeToken('reader-1|s1')
      paymentsStore.readSession()
      firstTipWriter.accountOpened(opening.id, 'reader-1')
      firstTipWriter.grantAsked(opening.id, 'reader-1', {
        requestId: `request-${opening.id}`,
        articleId: 'a1' as never,
        amountCents: 100,
        highlight: null,
        madeAt: { steady: 0, wall: 0 },
      })
      firstTipWriter.heldTip(opening.id, {
        requestId: `request-${opening.id}`,
        endsAt: Date.now() + LIFE,
      })
    }

    it('Back asks what became of it, and never says that it was not sent', async () => {
      const s = server('held')
      held()
      const seen: string[] = []
      const stop = firstTip.subscribe(() => seen.push(firstTip.get().phase))
      away()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(s.asked).toEqual([])
      back()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(s.asked.length).toBeGreaterThan(0)
      expect(firstTip.get()).toMatchObject({ phase: 'opening', id: opening.id })
      s.now.status = 'accepted'
      await vi.advanceTimersByTimeAsync(10_000)
      expect(firstTip.get()).toEqual({ phase: 'idle' })
      expect(seen).not.toContain('refused')
      expect(seen).not.toContain('ready')
      expect(record()).toBeNull()
      stop()
    })

    it('Back a second time, while the first answer is on its way: one question at a time, as with one Back', async () => {
      const askedIn = async (times: number) => {
        const s = server('held')
        opening = tipOf(`run-held-${times}`)
        held()
        let answer = () => {}
        s.now.wait = new Promise<void>((resolve) => (answer = resolve))
        away()
        back()
        for (let n = 1; n < times; n++) {
          await vi.advanceTimersByTimeAsync(500)
          away()
          await vi.advanceTimersByTimeAsync(500)
          back()
        }
        await vi.advanceTimersByTimeAsync(500)
        answer()
        s.now.wait = null
        await settle()
        const from = Date.now()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(firstTip.get()).toMatchObject({ phase: 'opening' })
        const count = s.asked.filter((at) => at > from).length
        s.now.status = 'accepted'
        await vi.advanceTimersByTimeAsync(20_000)
        expect(firstTip.get()).toEqual({ phase: 'idle' })
        return count
      }
      const once = await askedIn(1)
      expect(once).toBeGreaterThan(5)
      expect(await askedIn(3)).toBe(once)
    })

    it('what the ended flow notes of it changes nothing in its record', async () => {
      server('held')
      held()
      const late = {
        requestId: 'request-late',
        endsAt: Date.now() + 2 * LIFE,
      }
      const notes = [
        () => firstTipWriter.heldTip(opening.id, late),
        () => firstTipWriter.heldTip(opening.id, null),
        () => firstTipWriter.saveAsked(opening.id, 'request-late', Date.now()),
        () => firstTipWriter.accountOpened(opening.id, 'reader-1', 'pass-9'),
        () =>
          firstTipWriter.grantAsked(opening.id, 'reader-1', {
            requestId: 'request-late',
            articleId: 'a1' as never,
            amountCents: 100,
            highlight: null,
            madeAt: { steady: 9, wall: 9 },
          }),
      ]
      // On the page that works on it each of them is written.
      for (const note of notes) {
        const before = record()
        note()
        expect(record()).not.toBe(before)
      }
      away()
      back()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(firstTip.get()).toMatchObject({ phase: 'opening', id: opening.id })
      for (const note of notes) {
        const before = record()
        note()
        expect(record()).toBe(before)
      }
    })

    it('the hold’s late answer that it was accepted: the page asks itself, and says "sent" once', async () => {
      const s = server('held')
      held()
      away()
      back()
      await vi.advanceTimersByTimeAsync(5_000)
      toasts.length = 0
      firstTipWriter.followHeld(
        opening.id,
        'reader-1',
        { requestId: `request-${opening.id}`, endsAt: Date.now() + LIFE },
        true
      )
      expect(firstTip.get()).toMatchObject({ phase: 'opening', id: opening.id })
      expect(toasts).toEqual([])
      s.now.status = 'accepted'
      await vi.advanceTimersByTimeAsync(10_000)
      expect(firstTip.get()).toEqual({ phase: 'idle' })
      expect(toasts.length).toBe(1)
    })

    it('the server let go of it: only then "not sent"', async () => {
      const s = server('held')
      held()
      away()
      back()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(firstTip.get().phase).toBe('opening')
      s.now.status = 'failed'
      await vi.advanceTimersByTimeAsync(20_000)
      expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
    })
  })
})
