// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import type { SavedTipAnswer } from '@/shell/savedTip'
import { writeToken } from '../payments/sessionToken'

/**
 * A first tip saved while the network costs too much for a first gift, on
 * the reader's pages (shell/savedTip.ts, and its record in
 * shell/firstTip.ts): shown at once on every later page, sent and ended said
 * once and only on the server's word, and shown to its own reader only.
 */

const calls = vi.hoisted(() => ({
  made: [] as { name: string; args: unknown }[],
  answers: {} as Record<string, unknown>,
}))
vi.mock('@/components/newcomer/live/passkeyHttp', () => ({
  convexHttp: async (_url: string, _kind: string, fn: never, args: unknown) => {
    const name = getFunctionName(fn)
    calls.made.push({ name, args })
    const answer = calls.answers[name]
    if (answer instanceof Error) throw answer
    return answer
  },
}))
const toasts = vi.hoisted(() => [] as { title: string; description?: string }[])
vi.mock('@/system/toast', () => ({
  showToast: (toast: { title: string; description?: string }) =>
    void toasts.push(toast),
}))

const DAY = 24 * 3600_000
/** How often a page looks whether another tab let go (shell/firstTip.ts). */
const ELSEWHERE_LOOK_MS = 2_000
/** When a page that asks for a saved tip says that it still waits. */
const SAVED_ASK_SLOW_MS = 10_000
const NOW = Date.UTC(2027, 0, 11, 12)

type Tip = Exclude<NonNullable<SavedTipAnswer>, { state: 'again' }>
const answer = (more: Partial<Tip> = {}): Tip => ({
  requestId: 'press-1',
  state: 'saved',
  articleId: 'a1',
  path: '/tomas/ledger',
  title: 'The ledger',
  writer: 'Tomás Reyes',
  highlight: null,
  amountCents: 100,
  endsAt: NOW + 7 * DAY,
  reader: 'reader-1',
  here: true,
  ...more,
})

const ABOUT = { amount: '$1', writer: 'Tomás Reyes', title: 'The ledger' }

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
/** A page load: every module fresh, the browser's storage kept. */
async function page(user: string | null = 'reader-1') {
  vi.resetModules()
  toasts.length = 0
  for (const name of document.documentElement.getAttributeNames())
    if (name.startsWith('data-')) document.documentElement.removeAttribute(name)
  writeToken(user ? `${user}|s1` : null)
  const { firstTip, firstTipWriter } = await import('@/shell/firstTip')
  const saved = await import('@/shell/savedTip')
  await settle()
  return { store: firstTip, writer: firstTipWriter, ...saved }
}
const marked = () => document.documentElement.hasAttribute('data-tip-saved')
const record = () =>
  JSON.parse(localStorage.getItem('qt:first-tip:started') ?? 'null')
const names = () => calls.made.map(({ name }) => name)
/** At every change: no tip. */
const NO = new Set([false])
/** A press on a tip button of this reader, begun now, as the bar keeps it
 * (hooks/read/useEarlyPress.ts `tipsStood`), and whether it may still be a tip:
 * now, and at each change of the store, which is when the bar gets its button
 * back or loses it. `queued`: the same press as a tap that the balance keeps,
 * which brings no text and is asked about by its time alone. */
async function pressBegins(open: Awaited<ReturnType<typeof page>>) {
  const { mayBecomeTip } = await import('@/lib/payments/pressAfterResult')
  const { tipsStood } = await import('@/hooks/read/useEarlyPress')
  const at = Date.now()
  const text = tipsStood()
  const may = () => mayBecomeTip('reader-1', at, text)
  const changes = new Set<boolean>()
  const queued = new Set<boolean>()
  open.store.subscribe(() => {
    changes.add(may())
    queued.add(mayBecomeTip('reader-1', at))
  })
  vi.setSystemTime(at + 100)
  return { may, changes, queued }
}
const sight = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  localStorage.clear()
  calls.made.length = 0
  calls.answers = {}
})
afterEach(() => {
  delete (document as { visibilityState?: unknown }).visibilityState
  vi.unstubAllEnvs()
  vi.useRealTimers()
  localStorage.clear()
})

describe('a saved first tip on a later page', { timeout: 30_000 }, () => {
  it('is shown before the server answers, from this browser’s record, and stays when the server says the same', async () => {
    const before = await page()
    before.hearSavedTip(answer())
    expect(marked()).toBe(true)
    vi.setSystemTime(NOW + 2 * DAY)
    const after = await page()
    const atOnce = after.store.get()
    expect(atOnce).toMatchObject({
      phase: 'saved',
      id: 'press-1',
      articleId: 'a1',
      path: '/tomas/ledger',
      endsAt: NOW + 7 * DAY,
      amount: { cents: 100, short: '$1' },
      about: { amount: '$1', writer: 'Tomás Reyes', title: 'The ledger' },
    })
    expect(marked()).toBe(true)
    after.hearSavedTip(answer())
    expect(after.store.get()).toBe(atOnce)
    expect(toasts).toEqual([])
    expect(names()).toEqual([])
  })

  it('is never shown to another reader, and their page forgets it', async () => {
    const before = await page()
    before.hearSavedTip(answer())
    const after = await page('reader-2')
    expect(after.store.get().phase).toBe('idle')
    after.hearSavedTip(answer())
    expect(after.store.get().phase).toBe('idle')
    expect(marked()).toBe(false)
    expect(record()).toBeNull()
  })

  it('goes from an open page when another reader signs in, or this one signs out', async () => {
    for (const next of ['reader-2', null]) {
      localStorage.clear()
      const open = await page()
      open.hearSavedTip(answer())
      writeToken(next ? `${next}|s2` : null)
      const { paymentsStore } = await import('@/lib/payments/store')
      paymentsStore.readSession()
      expect(open.store.get().phase).toBe('idle')
      expect(marked()).toBe(false)
      expect(record()).toBeNull()
    }
  })

  it('a sign-out’s clean-up lets it go for good, while the session is still there', async () => {
    const open = await page()
    open.hearSavedTip(answer())
    open.store.setEnabled(true)
    const { clearNewcomer } = await import('@/shell/signOut/newcomerClear')
    await clearNewcomer()
    await settle()
    expect(open.store.get().phase).toBe('idle')
    expect(record()).toBeNull()
  })

  it('a record past its end says nothing: only the server knows what became of it', async () => {
    const before = await page()
    before.hearSavedTip(answer())
    vi.setSystemTime(NOW + 7 * DAY)
    const after = await page()
    expect(after.store.get().phase).toBe('idle')
    expect(record()).toBeNull()
  })
})

describe('the server’s word of a saved tip', { timeout: 30_000 }, () => {
  it('sent: said once, with the day, and the server is told it was said', async () => {
    const open = await page()
    open.hearSavedTip(answer())
    vi.setSystemTime(NOW + 3 * DAY)
    const sent = answer({ state: 'sent', sentAt: NOW + DAY })
    open.hearSavedTip(sent)
    open.hearSavedTip(sent)
    await settle()
    expect(toasts.map(({ title }) => title.replace(/\s/g, ' '))).toEqual([
      'Your saved $1 tip to Tomás Reyes was sent on January 12.',
    ])
    expect(calls.made).toEqual([
      { name: 'savedTips:seen', args: { requestId: 'press-1' } },
    ])
    expect(open.store.get().phase).toBe('idle')
    expect(record()).toBeNull()
  })

  it('sent, and the server never hears that it was said: the page keeps that it said so, and the next load says it and tells the server again', async () => {
    calls.answers['savedTips:seen'] = new Error('lost')
    const sent = answer({ state: 'sent', sentAt: NOW })
    for (const load of ['this load', 'the next one']) {
      calls.made.length = 0
      const open = await page()
      const { saidSavedTips } = await import('@/lib/payments/saidSavedTips')
      sight('hidden')
      open.hearSavedTip(sent)
      await settle()
      // Not said yet: nobody was there to read it.
      expect([...saidSavedTips], load).toEqual([])
      sight('visible')
      sight('visible')
      open.hearSavedTip(sent)
      await settle()
      expect([...saidSavedTips], load).toEqual(['press-1'])
      expect(toasts, load).toHaveLength(1)
      expect(names(), load).toEqual(['savedTips:seen'])
    }
  })

  it('sent: this browser holds its practice money’s key only where the tip was saved', async () => {
    const KEY = 'qt:practice-key-here'
    for (const here of [true, false]) {
      localStorage.clear()
      const open = await page()
      sight('hidden')
      open.hearSavedTip(answer({ here }))
      expect(localStorage.getItem(KEY)).toBeNull()
      open.hearSavedTip(answer({ here, state: 'sent', sentAt: NOW }))
      expect(localStorage.getItem(KEY)).toBe(here ? 'reader-1' : null)
      // Said now, so this page has nothing left to say in a later case.
      sight('visible')
      await settle()
      expect(toasts).toHaveLength(1)
    }
  })

  it('an end waits until the page is in sight', async () => {
    const open = await page()
    open.hearSavedTip(answer())
    sight('hidden')
    open.hearSavedTip(answer({ state: 'sent', sentAt: NOW }))
    await settle()
    expect(toasts).toEqual([])
    expect(names()).toEqual([])
    expect(open.store.get().phase).toBe('saved')
    sight('visible')
    await settle()
    expect(toasts.map(({ title }) => title)).toEqual([
      'Your saved $1 tip to Tomás Reyes was sent.',
    ])
    expect(names()).toEqual(['savedTips:seen'])
  })

  it('ended: said once with why, and never as sent', async () => {
    const why = {
      expired: 'Its 7 days ended before Quilltip could send it.',
      'signed-out': 'Signing out dropped it.',
      stopped: 'Quick tips were turned off for this device.',
      'article-gone': 'The article was taken down.',
      'text-changed': 'The article changed after you saved it.',
      'payout-changed': 'Where this tip is paid has changed.',
      price: 'The price of Lumens changed too much.',
      reset: 'Quilltip’s test contracts were replaced.',
      account: 'Your account changed after you saved it.',
      other: 'It could not go through.',
      'a reason of a later server': 'It could not go through.',
    }
    for (const [reason, words] of Object.entries(why)) {
      calls.made.length = 0
      const open = await page()
      open.hearSavedTip(answer())
      open.hearSavedTip(answer({ state: 'ended', reason }))
      open.hearSavedTip(answer({ state: 'ended', reason }))
      await settle()
      expect(toasts, reason).toEqual([
        {
          title: 'Your saved $1 tip to Tomás Reyes was not sent.',
          description: words,
          tone: 'info',
        },
      ])
      expect(open.store.get(), reason).toMatchObject({
        phase: 'refused',
        notSent: true,
        articleId: 'a1',
        why: words,
      })
      expect(names(), reason).toEqual(['savedTips:seen'])
      expect(record(), reason).toBeNull()
    }
  })

  it('none any more: an earlier tip goes, and one just saved here stays until the server has spoken of it', async () => {
    const open = await page()
    open.hearSavedTip(null)
    open.writer.set({
      phase: 'saved',
      id: 'press-2',
      reader: 'reader-1',
      articleId: 'a1',
      path: '/tomas/ledger',
      passage: null,
      amount: { cents: 100, display: '$1.00', short: '$1' },
      about: { amount: '$1', writer: 'Tomás Reyes', title: null },
      endsAt: NOW + 7 * DAY,
    })
    open.hearSavedTip(null)
    expect(open.store.get().phase).toBe('saved')
    open.hearSavedTip(answer({ requestId: 'press-2' }))
    open.hearSavedTip(null)
    expect(open.store.get().phase).toBe('idle')
    expect(toasts).toEqual([])
  })

  it.each<[string, SavedTipAnswer]>([
    ['sent', answer({ state: 'sent', sentAt: NOW })],
    ['ended', answer({ state: 'ended', reason: 'expired' })],
    ['dropped', answer({ state: 'ended', reason: 'dropped' })],
    ['none any more', null],
  ])(
    '%s: a press that began before that word is no tip, already as the bar gets its button back, and the next one is a tip',
    async (_, word) => {
      for (const shown of [true, false]) {
        localStorage.clear()
        const open = await page()
        if (shown) open.hearSavedTip(answer())
        const before = await pressBegins(open)
        expect(before.may()).toBe(!shown)
        open.hearSavedTip(word)
        // None at all is what every reader hears who never saved a tip.
        const over = shown || word !== null
        expect(before.may()).toBe(!over)
        if (shown) expect([before.changes, before.queued]).toEqual([NO, NO])
        vi.setSystemTime(Date.now() + 100)
        expect((await pressBegins(open)).may()).toBe(true)
      }
    }
  )

  it.each<[string, SavedTipAnswer]>([
    ['sent', answer({ state: 'sent', sentAt: NOW })],
    ['none any more', null],
  ])(
    'saved on another phone, and %s: a press from before this page heard of it is no tip as the bar gets its button back, and the next one is',
    async (_, word) => {
      const open = await page()
      const press = await pressBegins(open)
      open.hearSavedTip(answer())
      press.changes.clear()
      press.queued.clear()
      open.hearSavedTip(word)
      expect([press.changes, press.queued]).toEqual([NO, NO])
      expect(press.may()).toBe(false)
      vi.setSystemTime(Date.now() + 100)
      expect((await pressBegins(open)).may()).toBe(true)
    }
  )

  it('none any more, for a tip that this page has just saved: no end, and its press stays no tip', async () => {
    const open = await page()
    open.hearSavedTip(answer())
    const saved = open.store.get() as Parameters<typeof open.writer.set>[0]
    open.writer.set({ phase: 'idle' })
    open.hearSavedTip(null)
    open.writer.set({ ...saved, id: 'press-2' } as typeof saved)
    const press = await pressBegins(open)
    open.hearSavedTip(null)
    expect([press.may(), open.store.get().phase]).toEqual([false, 'saved'])
    vi.setSystemTime(Date.now() + 100)
    expect((await pressBegins(open)).may()).toBe(false)
  })

  it('a word of another reader’s tip ends nothing of this one', async () => {
    const open = await page()
    open.hearSavedTip(answer())
    const press = await pressBegins(open)
    open.hearSavedTip(
      answer({ state: 'sent', sentAt: NOW, reader: 'reader-2' })
    )
    expect(press.may()).toBe(false)
    vi.setSystemTime(Date.now() + 100)
    expect((await pressBegins(open)).may()).toBe(false)
  })

  it('ended while an article’s bar is there: the bar says it, and no notice does too', async () => {
    const heard = vi.fn()
    addEventListener('qt:gift-on-way', heard)
    const open = await page()
    const bar = document.body.appendChild(document.createElement('div'))
    bar.className = 'qt-read__dock'
    bar.getClientRects = () => [{}] as unknown as DOMRectList
    open.hearSavedTip(answer({ state: 'ended', reason: 'expired' }))
    await settle()
    expect(toasts).toEqual([])
    expect(open.store.get()).toMatchObject({ phase: 'refused', notSent: true })
    expect(document.documentElement.hasAttribute('data-first-tip-end')).toBe(
      true
    )
    expect(heard).toHaveBeenCalled()
    // A page of the reader's that is kept out of sight says nothing.
    const next = await page()
    bar.getClientRects = () => [] as unknown as DOMRectList
    next.hearSavedTip(answer({ state: 'ended', reason: 'expired' }))
    expect(toasts).toHaveLength(1)
    removeEventListener('qt:gift-on-way', heard)
    bar.remove()
  })

  it('saved as another reader signs in: never shown to them, nor kept as theirs', async () => {
    const open = await page('reader-2')
    open.writer.set({
      phase: 'saved',
      id: 'press-4',
      reader: 'reader-1',
      articleId: 'a1',
      path: '/tomas/ledger',
      passage: null,
      amount: { cents: 100, display: '$1.00', short: '$1' },
      about: { amount: '$1', writer: 'Tomás Reyes', title: null },
      endsAt: NOW + 7 * DAY,
    })
    expect(open.store.get().phase).toBe('idle')
    expect(marked()).toBe(false)
    expect(record()).toBeNull()
  })

  it('a word from before its reader left is not used again when they are back', async () => {
    const open = await page()
    open.hearSavedTip(answer())
    const { paymentsStore } = await import('@/lib/payments/store')
    for (const user of [null, 'reader-1']) {
      writeToken(user ? `${user}|s2` : null)
      paymentsStore.readSession()
    }
    sight('visible')
    expect(open.store.get().phase).toBe('idle')
    open.hearSavedTip(answer())
    expect(open.store.get().phase).toBe('saved')
  })

  it('an article that is not there to open: kept over a reload, with no address', async () => {
    const before = await page()
    before.hearSavedTip(answer({ path: null }))
    const after = await page()
    expect(after.store.get()).toMatchObject({ phase: 'saved', path: null })
  })

  it('while a press is under way, nothing changes under it', async () => {
    const open = await page()
    open.writer.set({
      phase: 'opening',
      id: 'press-3',
      articleId: 'a1',
      passage: null,
      amount: { cents: 100, display: '$1.00', short: '$1' },
      detail: '',
    })
    open.hearSavedTip(answer({ requestId: 'press-3' }))
    expect(open.store.get().phase).toBe('opening')
    open.writer.set({ phase: 'idle' })
    expect(open.store.get()).toMatchObject({ phase: 'saved', id: 'press-3' })
  })
})

describe('dropping a saved tip', { timeout: 30_000 }, () => {
  const DROPPED = { state: 'ended', reason: 'dropped' }
  type Page = Awaited<ReturnType<typeof page>>
  /** The tip as the sheet has it when "Drop this tip" is pressed. */
  const shown = (open: Page) => {
    const now = open.store.get()
    if (now.phase !== 'saved') throw new Error('no saved tip is shown')
    return now
  }
  const said = () =>
    toasts.map(({ title, description }) =>
      description ? `${title} ${description}` : title
    )

  it('is said on the server’s answer only, and its end is not said twice', async () => {
    calls.answers['savedTips:drop'] = DROPPED
    const open = await page()
    open.hearSavedTip(answer())
    await expect(open.dropSavedTip(shown(open))).resolves.toBe('over')
    expect(open.store.get().phase).toBe('idle')
    // A word of it from before the drop does not bring it back.
    open.hearSavedTip(answer())
    expect(open.store.get().phase).toBe('idle')
    // The server is told at once, not at its next word: a reload now does
    // not hear of the drop as news.
    expect(names()).toEqual(['savedTips:drop', 'savedTips:seen'])
    open.hearSavedTip(answer({ state: 'ended', reason: 'dropped' }))
    await settle()
    expect(said()).toEqual(['Your tip was dropped. Nothing was sent.'])
    expect(names()).toEqual(['savedTips:drop', 'savedTips:seen'])
  })

  it('too late: it is said to be sent, at once and once, and never to be dropped', async () => {
    calls.answers['savedTips:drop'] = { state: 'sent', sentAt: NOW }
    const open = await page()
    open.hearSavedTip(answer())
    await expect(open.dropSavedTip(shown(open))).resolves.toBe('over')
    expect(localStorage.getItem('qt:practice-key-here')).toBe('reader-1')
    expect(open.store.get().phase).toBe('idle')
    open.hearSavedTip(answer())
    open.hearSavedTip(answer({ state: 'sent', sentAt: NOW }))
    await settle()
    expect(open.store.get().phase).toBe('idle')
    expect(said()).toEqual(['Your saved $1 tip to Tomás Reyes was sent.'])
    expect(names()).toEqual(['savedTips:drop', 'savedTips:seen'])
  })

  it('ended before the press: said with its own reason, once, and never to be dropped', async () => {
    calls.answers['savedTips:drop'] = { state: 'ended', reason: 'expired' }
    const open = await page()
    open.hearSavedTip(answer())
    await expect(open.dropSavedTip(shown(open))).resolves.toBe('over')
    open.hearSavedTip(answer({ state: 'ended', reason: 'expired' }))
    await settle()
    expect(said()).toEqual([
      'Your saved $1 tip to Tomás Reyes was not sent. Its 7 days ended before Quilltip could send it.',
    ])
    expect(names()).toEqual(['savedTips:drop', 'savedTips:seen'])
  })

  it('with no answer: nothing is said of its end, and it stays until the server’s word', async () => {
    for (const given of [new Error('offline'), null, {}]) {
      calls.answers['savedTips:drop'] = given
      calls.made.length = 0
      const open = await page()
      open.hearSavedTip(answer())
      await expect(open.dropSavedTip(shown(open))).resolves.toBe('no-answer')
      expect(toasts).toEqual([])
      expect(open.store.get().phase).toBe('saved')
      expect(names()).toEqual(['savedTips:drop'])
    }
  })

  it('dropped, and the answer lost: how it ended is asked again when the server has it no more, and said once', async () => {
    for (const [end, words] of [
      [DROPPED, 'Your tip was dropped. Nothing was sent.'],
      [
        { state: 'sent', sentAt: NOW },
        'Your saved $1 tip to Tomás Reyes was sent.',
      ],
    ] as const) {
      calls.answers['savedTips:drop'] = new Error('lost')
      calls.made.length = 0
      const open = await page()
      open.hearSavedTip(answer())
      await expect(open.dropSavedTip(shown(open))).resolves.toBe('no-answer')
      calls.answers['savedTips:drop'] = end
      open.hearSavedTip(null)
      expect(open.store.get().phase).toBe('idle')
      await settle()
      expect(said()).toEqual([words])
      open.hearSavedTip(null)
      await settle()
      expect(said()).toEqual([words])
      expect(names()).toEqual([
        'savedTips:drop',
        'savedTips:drop',
        'savedTips:seen',
      ])
    }
  })

  it('the server’s word comes before the lost answer is given up: asked once more, then left', async () => {
    let lose = () => {}
    calls.answers['savedTips:drop'] = new Promise((_, no) => {
      lose = () => no(new Error('lost'))
    })
    const open = await page()
    open.hearSavedTip(answer())
    const dropping = open.dropSavedTip(shown(open))
    open.hearSavedTip(null)
    expect(open.store.get().phase).toBe('idle')
    lose()
    await expect(dropping).resolves.toBe('no-answer')
    await settle()
    expect(toasts).toEqual([])
    expect(names()).toEqual(['savedTips:drop', 'savedTips:drop'])
  })

  it('an answer that comes when another reader is here, or none, is said to nobody', async () => {
    for (const next of ['reader-2|s2', null])
      for (const end of [DROPPED, { state: 'sent', sentAt: NOW }]) {
        localStorage.clear()
        calls.made.length = 0
        let give = () => {}
        calls.answers['savedTips:drop'] = new Promise((yes) => {
          give = () => yes(end)
        })
        const open = await page()
        open.hearSavedTip(answer())
        const dropping = open.dropSavedTip(shown(open))
        writeToken(next)
        give()
        await expect(dropping).resolves.toBe('over')
        await settle()
        expect(toasts).toEqual([])
        expect(names()).toEqual(['savedTips:drop'])
        expect(localStorage.getItem('qt:practice-key-here')).toBeNull()
        // An end the press itself found, for its own reader only: its
        // "Saving your tip" goes with no word.
        open.writer.set({
          phase: 'opening',
          id: 'press-1',
          articleId: 'a1',
          passage: null,
          amount: { cents: 100, display: '$1.00', short: '$1' },
          detail: '',
        })
        open.writer.savedEnded({
          id: 'press-1',
          reader: 'reader-1',
          articleId: 'a1',
          about: ABOUT,
          why: 'It was dropped.',
        })
        expect(open.store.get().phase).toBe('idle')
        expect(toasts).toEqual([])
      }
  })
})

describe(
  'starting again after one that ended unsent',
  { timeout: 30_000 },
  () => {
    const again = (reader = 'reader-1') =>
      ({ state: 'again', reader, credentialId: 'pass-1' }) as const
    const offered = () =>
      document.documentElement.hasAttribute('data-gift-unasked')
    const onWay = () =>
      document.documentElement.hasAttribute('data-gift-on-way')
    const opening = (id = 'press-2') => ({
      phase: 'opening' as const,
      id,
      articleId: 'a1',
      passage: null,
      amount: { cents: 100, display: '$1.00', short: '$1' },
      detail: '',
    })

    it('dropped, and the server takes another: the bar offers it with their passkey, on later visits too, for as long as the server says so', async () => {
      calls.answers['savedTips:drop'] = { state: 'ended', reason: 'dropped' }
      const open = await page()
      open.hearSavedTip(answer())
      const saved = open.store.get()
      if (saved.phase === 'saved') await open.dropSavedTip(saved)
      expect(names()).toEqual(['savedTips:drop', 'savedTips:seen'])
      expect(offered()).toBe(false)
      open.hearSavedTip(again())
      expect(offered()).toBe(true)
      expect(open.writer.unaskedCredential()).toEqual({
        credentialId: 'pass-1',
        user: 'reader-1',
        afterSaved: true,
      })
      vi.advanceTimersByTime(DAY)
      expect(offered()).toBe(true)
      const later = await page()
      expect(offered()).toBe(false)
      later.hearSavedTip(again())
      expect(offered()).toBe(true)
      later.hearSavedTip(null)
      expect(offered()).toBe(false)
      expect(later.writer.unaskedCredential()).toBeNull()
    })

    it('a word of it while a saved tip is still shown lets that one go first', async () => {
      const open = await page()
      open.hearSavedTip(answer())
      open.hearSavedTip(again())
      expect(open.store.get().phase).toBe('idle')
      expect({ marked: marked(), offered: offered() }).toEqual({
        marked: false,
        offered: true,
      })
    })

    it('is not offered while a press is under way or a tip is saved, and is there again after a press that sent nothing', async () => {
      const open = await page()
      open.hearSavedTip(again())
      vi.setSystemTime(NOW + DAY)
      open.writer.set(opening())
      expect(offered()).toBe(false)
      // The press's own time, not the offer's.
      expect(record()).toMatchObject({ id: 'press-2', at: NOW + DAY })
      open.hearSavedTip(again())
      expect(offered()).toBe(false)
      open.writer.set({
        phase: 'refused',
        id: 'press-2',
        articleId: 'a1',
        notSent: true,
      })
      expect(offered()).toBe(true)
      open.writer.set(opening('press-3'))
      open.hearSavedTip(answer({ requestId: 'press-3' }))
      open.writer.set({ phase: 'idle' })
      expect(open.store.get().phase).toBe('saved')
      expect(offered()).toBe(false)
    })

    it('speaks to its own reader only, and goes when they leave', async () => {
      const open = await page('reader-2')
      open.hearSavedTip(again('reader-1'))
      expect(offered()).toBe(false)
      const own = await page()
      own.hearSavedTip(again())
      expect(offered()).toBe(true)
      writeToken('reader-2|s2')
      const { paymentsStore } = await import('@/lib/payments/store')
      paymentsStore.readSession()
      expect(offered()).toBe(false)
      expect(own.writer.unaskedCredential()).toBeNull()
    })

    it('a reloaded page’s own start is told apart: its account made no saved tip', async () => {
      const before = await page(null)
      before.writer.set(opening())
      writeToken('reader-1|s1')
      before.writer.accountOpened('press-2', 'reader-1', 'pass-2')
      const after = await page()
      expect(offered()).toBe(true)
      expect(after.writer.unaskedCredential()).toEqual({
        credentialId: 'pass-2',
        user: 'reader-1',
      })
      // With no answer of another start, the server's word takes nothing off.
      after.hearSavedTip(null)
      expect(offered()).toBe(true)
    })

    describe('the page reloaded after the passkey, before the tip was saved', () => {
      const end = () =>
        document.documentElement.hasAttribute('data-first-tip-end')
      const reloaded = async () => {
        const before = await page(null)
        before.writer.set(opening())
        writeToken('reader-1|s1')
        before.writer.accountOpened('press-2', 'reader-1', 'pass-2', true)
        return page()
      }
      const notSent = {
        phase: 'refused',
        id: 'press-2',
        notSent: true,
        unconfirmed: true,
      }

      it('says that nothing was sent, and offers the start signed in, for an account that may not be open', async () => {
        const after = await reloaded()
        expect(after.store.get()).toMatchObject(notSent)
        expect(end()).toBe(true)
        expect(offered()).toBe(true)
        expect(after.writer.unaskedCredential()).toEqual({
          credentialId: 'pass-2',
          user: 'reader-1',
          afterSaved: true,
        })
        // The server has no tip of it, or one that was never signed.
        after.hearSavedTip(null)
        expect(after.store.get()).toMatchObject(notSent)
        expect(offered()).toBe(true)
        expect(record()).toMatchObject({ id: 'press-2', user: 'reader-1' })
      })

      it('a tip the server did save takes the place of both, on the next page too', async () => {
        const after = await reloaded()
        after.hearSavedTip(null)
        after.hearSavedTip(answer({ requestId: 'request-9' }))
        const saved = { phase: 'saved', id: 'request-9', reader: 'reader-1' }
        expect(after.store.get()).toMatchObject(saved)
        expect({ marked: marked(), offered: offered(), end: end() }).toEqual({
          marked: true,
          offered: false,
          end: false,
        })
        expect(after.writer.unaskedCredential()).toBeNull()
        const next = await page()
        expect(next.store.get()).toMatchObject(saved)
        expect({ offered: offered(), end: end() }).toEqual({
          offered: false,
          end: false,
        })
        expect(toasts).toEqual([])
      })

      it('is said to nobody else', async () => {
        await reloaded()
        const other = await page('reader-2')
        expect(other.store.get().phase).toBe('idle')
        expect({ offered: offered(), end: end() }).toEqual({
          offered: false,
          end: false,
        })
        expect(record()).toBeNull()
      })
    })

    describe('the page reloaded while its tip was being saved', () => {
      const RELEASE = 'savedTips:release'
      const end = () =>
        document.documentElement.hasAttribute('data-first-tip-end')
      /** `madeAgo`: how long ago the id of this save was made. */
      const saving = async (
        released?: unknown,
        id = 'request-9',
        madeAgo = 2_000
      ) => {
        calls.answers[RELEASE] = released
        const before = await page(null)
        before.writer.set(opening())
        writeToken('reader-1|s1')
        before.writer.accountOpened('press-2', 'reader-1', 'pass-2', true)
        before.writer.saveAsked('press-2', id, Date.now() - madeAgo)
        // Safari fails the open request as the reload begins, and this page
        // still runs.
        before.writer.set({
          phase: 'refused',
          id: 'press-2',
          articleId: 'a1',
          unanswered: true,
        })
        expect(names()).toEqual([])
        const after = await page()
        await settle()
        return after
      }
      const asks = {
        phase: 'opening',
        id: 'press-2',
        words: 'Checking',
        detail: 'Your first tip',
        amount: { cents: 100 },
      }
      const notSaved = {
        phase: 'refused',
        id: 'press-2',
        notSent: true,
        unconfirmed: true,
        unsaved: true,
      }
      const marks = () => ({
        marked: marked(),
        offered: offered(),
        end: end(),
      })
      const nothing = { marked: false, offered: false, end: false }
      const NONE = [
        null,
        {
          state: 'again' as const,
          reader: 'reader-1',
          credentialId: 'pass-2',
        },
      ]

      it('has the server close it, by its own request: before the answer nothing is said of the tip, and no other is offered', async () => {
        const after = await saving(new Promise(() => {}))
        expect(calls.made).toEqual([
          { name: RELEASE, args: { requestId: 'request-9' } },
        ])
        expect(after.store.get()).toMatchObject(asks)
        // None yet is no answer: its signature may still be under way.
        for (const word of NONE) after.hearSavedTip(word)
        after.writer.startAgain(
          { user: 'reader-1', credentialId: 'pass-2' },
          'gift'
        )
        expect(marks()).toEqual(nothing)
        expect(after.store.get()).toMatchObject(asks)
      })

      it('closed: it is not saved, and one press starts it signed in', async () => {
        const after = await saving('none')
        expect(after.store.get()).toMatchObject(notSaved)
        expect(marks()).toEqual({ marked: false, offered: true, end: true })
        expect(after.writer.unaskedCredential()).toEqual({
          credentialId: 'pass-2',
          user: 'reader-1',
          afterSaved: true,
        })
        // Its words are not said again later, and it is not asked for again.
        for (const word of NONE) after.hearSavedTip(word)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(after.store.get()).toMatchObject(notSaved)
        expect(names()).toEqual([RELEASE])
      })

      it('signed first: it asks on, and the word of the one saved tip ends it, with no offer', async () => {
        const after = await saving('signed')
        for (const word of NONE) after.hearSavedTip(word)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(after.store.get()).toMatchObject(asks)
        expect(marks()).toEqual(nothing)
        after.hearSavedTip(answer({ requestId: 'request-9' }))
        const saved = { phase: 'saved', id: 'request-9', reader: 'reader-1' }
        expect(after.store.get()).toMatchObject(saved)
        expect(marks()).toEqual({ marked: true, offered: false, end: false })
        const asked = names().length
        await vi.advanceTimersByTimeAsync(11 * 60_000)
        expect(names()).toHaveLength(asked)
        expect(after.store.get()).toMatchObject(saved)
        expect(record()).toMatchObject({ id: 'request-9', user: 'reader-1' })
        expect(toasts).toEqual([])
      })

      it('the word of the saved tip comes before the answer: that answer changes nothing', async () => {
        let give = (_answer: string) => {}
        const after = await saving(new Promise((r) => (give = r)))
        after.hearSavedTip(answer({ requestId: 'request-9' }))
        give('signed')
        await settle()
        expect(after.store.get()).toMatchObject({
          phase: 'saved',
          id: 'request-9',
        })
        expect(marks()).toEqual({ marked: true, offered: false, end: false })
      })

      it('it was sent already: said once, with no offer', async () => {
        const after = await saving('signed')
        after.hearSavedTip(
          answer({ requestId: 'request-9', state: 'sent', sentAt: NOW })
        )
        expect(after.store.get()).toEqual({ phase: 'idle' })
        expect(marks()).toEqual(nothing)
        expect(toasts).toHaveLength(1)
        expect(record()).toBeNull()
      })

      it.each([
        ['none', 'request-9', 'refused', true],
        ['not-here', 'request-9', 'refused', true],
        ['told', 'request-9', 'idle', false],
      ] as const)(
        'the answer is "%s": a press that began before it is no tip, already as the bar gets its button back, and the next one is a tip, though the note still stands',
        async (word, id, phase, stands) => {
          let give = (_answer: string) => {}
          const after = await saving(new Promise((r) => (give = r)))
          const press = await pressBegins(after)
          expect(press.may()).toBe(false)
          give(word)
          await settle()
          expect([press.changes, press.queued]).toEqual([NO, NO])
          expect(after.store.get().phase).toBe(phase)
          expect(press.may()).toBe(false)
          expect(record()?.saving).toBe(stands ? id : undefined)
          vi.setSystemTime(Date.now() + 100)
          expect((await pressBegins(after)).may()).toBe(true)
        }
      )

      it('signed, or not known yet, is no end: every press stays no tip until the word of the saved tip’s own end', async () => {
        for (const word of ['signed', 'not-yet', undefined]) {
          localStorage.clear()
          calls.made.length = 0
          const after = await saving(word)
          const press = await pressBegins(after)
          await vi.advanceTimersByTimeAsync(3_000)
          expect(press.may(), String(word)).toBe(false)
          after.hearSavedTip(
            answer({ requestId: 'request-9', state: 'sent', sentAt: NOW })
          )
          expect([...press.changes], String(word)).toEqual([false])
          expect(press.may(), String(word)).toBe(false)
          vi.setSystemTime(Date.now() + 100)
          expect((await pressBegins(after)).may(), String(word)).toBe(true)
        }
      })

      it('another page has told of its end: nothing is said of it here', async () => {
        const after = await saving('told')
        expect(after.store.get()).toEqual({ phase: 'idle' })
        expect(marks()).toEqual(nothing)
        expect(toasts).toEqual([])
        expect(record()).toBeNull()
      })

      it('its end is said before the page has read its note: it is not asked about for long', async () => {
        const read = vi.fn(async () => {
          await new Promise((r) => setTimeout(r, 50))
          return { held: [] }
        })
        vi.stubGlobal('navigator', { locks: { query: read } })
        try {
          const after = await saving('signed')
          after.hearSavedTip(
            answer({ requestId: 'request-9', state: 'sent', sentAt: NOW })
          )
          expect(toasts).toHaveLength(1)
          await vi.advanceTimersByTimeAsync(60)
          expect(read).toHaveBeenCalled()
          // The server has heard by now that it was read.
          calls.answers[RELEASE] = 'told'
          await vi.advanceTimersByTimeAsync(3_000)
          expect(after.store.get()).toEqual({ phase: 'idle' })
          expect(marks()).toEqual(nothing)
          expect(toasts).toHaveLength(1)
          expect(record()).toBeNull()
        } finally {
          vi.unstubAllGlobals()
        }
      })

      const ASK = 'tabs:checkTipRequests'
      const lost = {
        phase: 'refused',
        id: 'press-2',
        notSent: true,
        lost: true,
      }
      const agoIs = (restoredAgoMs?: number) => [
        {
          ...{ requestId: 'none-p', state: 'unknown', why: 'not-here' },
          ...(restoredAgoMs === undefined ? {} : { restoredAgoMs }),
        },
      ]

      it('the server’s data may lack it: nobody can tell, said once, and one press is free', async () => {
        const after = await saving('not-here')
        expect(after.store.get()).toMatchObject(lost)
        expect(after.store.get()).not.toHaveProperty('unsaved')
        expect(marks()).toEqual({ marked: false, offered: true, end: true })
        await vi.advanceTimersByTimeAsync(60_000)
        // Its id names a number, so the server knew by itself.
        expect(names()).toEqual([RELEASE])
      })

      it('while tips are held back it asks on', async () => {
        const after = await saving('not-yet', 'none-p')
        await vi.advanceTimersByTimeAsync(6_000)
        expect(after.store.get()).toMatchObject(asks)
        expect(names()).toEqual([RELEASE, RELEASE, RELEASE])
      })

      it.each([
        [
          'after the data was put back: it is not saved',
          2_000,
          2_001,
          notSaved,
        ],
        ['at the same moment: nobody can tell', 2_000, 2_000, lost],
        ['ahead of this clock: nobody can tell', -1, 2_000, lost],
        ['and the server names no time', 2_000, undefined, lost],
      ])(
        'an id that a page made with no number yet, %s',
        async (_, madeAgo, ago, ended) => {
          calls.answers[ASK] = agoIs(ago)
          const after = await saving('not-here', 'none-p', madeAgo)
          expect(calls.made).toEqual([
            { name: RELEASE, args: { requestId: 'none-p' } },
            { name: ASK, args: { requestIds: ['none-p'] } },
          ])
          expect(after.store.get()).toMatchObject(ended)
        }
      )

      it('noted by a page of the release before, with no time of the id: nobody can tell', async () => {
        calls.answers[ASK] = agoIs(60_000)
        const before = await page(null)
        before.writer.set(opening())
        writeToken('reader-1|s1')
        before.writer.accountOpened('press-2', 'reader-1', 'pass-2', true)
        localStorage.setItem(
          'qt:first-tip:started',
          JSON.stringify({ ...record(), saving: 'none-p' })
        )
        calls.answers[RELEASE] = 'not-here'
        const after = await page()
        await settle()
        expect(after.store.get()).toMatchObject(lost)
      })

      it('the second question has no answer: both are asked again, and nothing is said before', async () => {
        calls.answers[ASK] = new Error('network')
        const after = await saving('not-here', 'none-p')
        expect(after.store.get()).toMatchObject(asks)
        await vi.advanceTimersByTimeAsync(3_000)
        expect(names()).toEqual([RELEASE, ASK, RELEASE, ASK])
        expect(after.store.get()).toMatchObject(asks)
        calls.answers[ASK] = agoIs(60_000)
        await vi.advanceTimersByTimeAsync(3_000)
        expect(after.store.get()).toMatchObject(notSaved)
      })

      it('no answer: it is asked again under the same request, until there is one', async () => {
        const after = await saving(new Error('network'))
        await vi.advanceTimersByTimeAsync(6_000)
        expect(after.store.get()).toMatchObject(asks)
        expect(calls.made).toEqual(
          Array(3).fill({ name: RELEASE, args: { requestId: 'request-9' } })
        )
        calls.answers[RELEASE] = 'none'
        await vi.advanceTimersByTimeAsync(3_000)
        expect(after.store.get()).toMatchObject(notSaved)
        expect(offered()).toBe(true)
      })

      it('a server that cannot answer: it says that it still waits, and ends after the press’s ten minutes with nothing said', async () => {
        const after = await saving(new Error('Could not find public function'))
        await vi.advanceTimersByTimeAsync(SAVED_ASK_SLOW_MS - 1)
        expect(after.store.get()).toMatchObject(asks)
        await vi.advanceTimersByTimeAsync(1)
        expect(after.store.get()).toMatchObject({
          ...asks,
          detail: 'Still waiting for confirmation. No need to send again.',
        })
        await vi.advanceTimersByTimeAsync(10 * 60_000)
        expect(after.store.get()).toEqual({ phase: 'idle' })
        expect(marks()).toEqual(nothing)
        expect(toasts).toEqual([])
        expect(record()).toBeNull()
        // It is over: asked no more, and an answer now speaks of no press.
        const asked = names().length
        calls.answers[RELEASE] = 'none'
        await vi.advanceTimersByTimeAsync(60_000)
        expect(names()).toHaveLength(asked)
        expect(after.store.get()).toEqual({ phase: 'idle' })
      })

      it('noted by an earlier build, with no request: nothing is claimed, and a saved tip is shown', async () => {
        const note = () => {
          const kept = record()
          localStorage.setItem(
            'qt:first-tip:started',
            JSON.stringify({ ...kept, saving: true })
          )
        }
        for (const saved of [false, true]) {
          localStorage.clear()
          calls.made.length = 0
          const before = await page(null)
          before.writer.set(opening())
          writeToken('reader-1|s1')
          before.writer.accountOpened('press-2', 'reader-1', 'pass-2', true)
          note()
          const after = await page()
          for (const word of NONE) after.hearSavedTip(word)
          expect(after.store.get()).toMatchObject(asks)
          expect(marks()).toEqual(nothing)
          if (saved) after.hearSavedTip(answer({ requestId: 'request-9' }))
          await vi.advanceTimersByTimeAsync(10 * 60_000)
          expect(after.store.get().phase).toBe(saved ? 'saved' : 'idle')
          expect(names()).toEqual([])
          expect(toasts).toEqual([])
        }
      })

      it('is never asked with another reader’s sign-in, though this page has not heard of it yet', async () => {
        const after = await saving(undefined)
        expect(names()).toEqual([RELEASE])
        writeToken('reader-2|s2')
        await vi.advanceTimersByTimeAsync(9_000)
        expect(names()).toEqual([RELEASE])
        expect(after.store.get()).toMatchObject(asks)
        // The reader is back: it asks on, and gets its answer.
        writeToken('reader-1|s1')
        calls.answers[RELEASE] = 'none'
        await vi.advanceTimersByTimeAsync(3_001)
        expect(names()).toEqual([RELEASE, RELEASE])
        expect(after.store.get()).toMatchObject(notSaved)
      })

      it('is asked for its own reader only, and an answer that comes after they left is nobody’s', async () => {
        let give = (_answer: string) => {}
        const after = await saving(new Promise((r) => (give = r)))
        expect(after.store.get()).toMatchObject(asks)
        writeToken('reader-2|s2')
        const { paymentsStore } = await import('@/lib/payments/store')
        paymentsStore.readSession()
        give('none')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(after.store.get()).toEqual({ phase: 'idle' })
        expect(marks()).toEqual(nothing)
        expect(toasts).toEqual([])
        expect(names()).toEqual([RELEASE])
        expect(record()).toBeNull()
      })
    })

    it('gives way to practice money another tab asks for, and is there again once that tab lets go', async () => {
      const STARTED = 'qt:first-tip:started'
      const LOCK = 'quilltip:first-tip'
      const other = {
        id: 'other-tab',
        articleId: 'a1',
        at: NOW,
        user: 'reader-1',
        amount: { cents: 100, display: '$1.00', short: '$1' },
        passage: null,
      }
      const works = () =>
        localStorage.setItem(
          LOCK,
          JSON.stringify({ tab: 'other', at: Date.now() })
        )
      const look = async () => {
        await vi.advanceTimersByTimeAsync(ELSEWHERE_LOOK_MS + 1)
        await settle()
      }
      const marks = () => ({ onWay: onWay(), offered: offered() })
      localStorage.setItem(STARTED, JSON.stringify(other))
      works()
      const open = await page()
      open.hearSavedTip(again())
      expect(marks()).toEqual({ onWay: false, offered: true })
      localStorage.setItem(STARTED, JSON.stringify({ ...other, askedAt: NOW }))
      works()
      await look()
      expect(marks()).toEqual({ onWay: true, offered: false })
      // The server's word of another start says nothing of that money.
      open.hearSavedTip(null)
      expect(marks()).toEqual({ onWay: true, offered: false })
      open.hearSavedTip(again())
      localStorage.removeItem(STARTED)
      localStorage.removeItem(LOCK)
      await look()
      expect(marks()).toEqual({ onWay: false, offered: true })
    })

    it('never stands over practice money that may still land', async () => {
      const before = await page()
      before.writer.set(opening())
      before.writer.accountOpened('press-2', 'reader-1')
      before.writer.grantAsked('press-2', 'reader-1', {
        requestId: 'request-2',
        articleId: 'a1' as never,
        amountCents: 100,
        highlight: null,
        madeAt: { steady: 0, wall: NOW },
      })
      const after = await page()
      expect(onWay()).toBe(true)
      after.hearSavedTip(again())
      expect({ onWay: onWay(), offered: offered() }).toEqual({
        onWay: true,
        offered: false,
      })
      // Its time is over, and the server still takes another.
      vi.advanceTimersByTime(11 * 60_000)
      expect({ onWay: onWay(), offered: offered() }).toEqual({
        onWay: false,
        offered: true,
      })
    })
  }
)

describe('signing out with a saved tip', { timeout: 30_000 }, () => {
  const asked = async (user: string | null) => {
    const { warnings } = await import('@/shell/signOut/newcomer')
    return Promise.all(warnings.map(({ check }) => check({ userId: user })))
  }

  it('asks first, where the tip was saved, and for its own reader', async () => {
    const open = await page()
    await expect(asked('reader-1')).resolves.toEqual([null])
    open.hearSavedTip(answer())
    await expect(asked('reader-1')).resolves.toEqual([
      'Your $1 tip to Tomás Reyes is saved, not sent. Signing out drops it. Stellar testnet. No cash value.',
    ])
    await expect(asked('reader-2')).resolves.toEqual([null])
    await expect(asked(null)).resolves.toEqual([null])
  })

  it('offline, it does not say that signing out drops it', async () => {
    const open = await page()
    open.hearSavedTip(answer())
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await expect(asked('reader-1')).resolves.toEqual([
      'Your $1 tip to Tomás Reyes is saved, not sent. You are offline, so signing out cannot drop it yet. Open Quilltip here again with a connection, and it is dropped. Until then it can still be sent. Stellar testnet. No cash value.',
    ])
    online.mockRestore()
  })

  it('says nothing in another browser, where signing out keeps the tip', async () => {
    const open = await page()
    open.hearSavedTip(answer({ here: false }))
    expect(open.store.get()).toMatchObject({ phase: 'saved', elsewhere: true })
    await expect(asked('reader-1')).resolves.toEqual([null])
  })
})

describe(
  'this browser’s note of it, for a sign-out',
  { timeout: 30_000 },
  () => {
    const noted = async () => {
      const { savedTipsHere } = await import('@/shell/signOut/savedTipNote')
      return savedTipsHere().map(({ id }) => id)
    }
    const load = async (user: string | null = 'reader-1') => {
      const open = await page(user)
      const { noteSavedTip } = await import('@/shell/signOut/savedTipNote')
      noteSavedTip('press-1')
      noteSavedTip('press-0')
      vi.setSystemTime(NOW + DAY)
      return open
    }

    it('stays while the tip waits, and one of an older tip goes', async () => {
      const open = await load()
      open.hearSavedTip(answer())
      expect(await noted()).toEqual(['press-1'])
    })

    it.each(['sent', 'ended'] as const)(
      'goes with the server’s word that the tip is %s, in its first minutes too',
      async (state) => {
        const open = await load()
        vi.setSystemTime(NOW + 1_000)
        open.hearSavedTip(answer({ state }))
        expect(await noted()).toEqual(['press-0'])
      }
    )

    it('goes when the reader has none any more: told on another device', async () => {
      for (const none of [
        null,
        { state: 'again', reader: 'reader-1', credentialId: 'c1' } as const,
      ]) {
        localStorage.clear()
        vi.setSystemTime(NOW)
        const open = await load()
        open.hearSavedTip(none)
        expect(await noted()).toEqual([])
      }
    })

    it('goes when the reader drops the tip, and stays with no answer', async () => {
      const open = await load()
      open.hearSavedTip(answer())
      const saved = open.store.get() as Parameters<typeof open.dropSavedTip>[0]
      await open.dropSavedTip(saved)
      expect(await noted()).toEqual(['press-1'])
      calls.answers['savedTips:drop'] = { state: 'ended', reason: 'dropped' }
      await open.dropSavedTip(saved)
      expect(await noted()).toEqual([])
    })

    it('stays when the server speaks to nobody, or of another reader’s tip', async () => {
      const nobody = await load(null)
      nobody.hearSavedTip(null)
      expect((await noted()).sort()).toEqual(['press-0', 'press-1'])
      localStorage.clear()
      vi.setSystemTime(NOW)
      const other = await load('reader-2')
      other.hearSavedTip(answer({ state: 'sent' }))
      expect((await noted()).sort()).toEqual(['press-0', 'press-1'])
    })
  }
)

describe('what a saved tip says of time', () => {
  it('names the moment it ends in the reader’s own time zone, and today by the hour', async () => {
    vi.stubEnv('TZ', 'Asia/Calcutta')
    const { savedWords } = await import('@/shell/savedTipWords')
    const plain = (words: string) => words.replace(/\s/g, ' ')
    const ends = Date.UTC(2027, 0, 11, 20)
    expect(plain(savedWords.kept(ends, false))).toBe(
      'Quilltip sends it when the network is cheaper, by January 12 at 1:30 AM. After that, or if you sign out here or link a wallet, it is dropped.'
    )
    expect(plain(savedWords.kept(ends, true))).toContain(
      'if you sign out where you saved it or link a wallet'
    )
    expect(plain(savedWords.barUntil(ends, ends - 2 * DAY))).toBe(
      'Kept until January 12'
    )
    expect(plain(savedWords.barUntil(ends, ends - 3600_000))).toBe(
      'Kept until 1:30 AM today'
    )
    expect(plain(savedWords.barUntil(ends, ends - 3 * 3600_000))).toBe(
      'Kept until January 12'
    )
  })
})
