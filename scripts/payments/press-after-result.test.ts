// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Which presses may still become a tip (lib/payments/pressAfterResult.ts):
 * none made while a tip of the same reader was on its way.
 */
const READER = 'reader-a'
const FIRST = `${READER}|session-1`
const NEXT = `${READER}|session-2`

type Modules = {
  results: typeof import('../../lib/payments/pressAfterResult')
  outbox: typeof import('../../lib/payments/outbox')
  load: typeof import('../../lib/payments/pageLoad')
  store: typeof import('../../lib/payments/store')
  actions: typeof import('../../lib/payments/storeActions')
  outboxKey: string
}
let m: Modules

/** The page loaded: its memory is new, storage stays. */
async function openPage(session: string | null = FIRST): Promise<Modules> {
  vi.resetModules()
  m = {
    results: await import('../../lib/payments/pressAfterResult'),
    outbox: await import('../../lib/payments/outbox'),
    load: await import('../../lib/payments/pageLoad'),
    store: await import('../../lib/payments/store'),
    actions: await import('../../lib/payments/storeActions'),
    outboxKey: (await import('../../lib/payments/storedTips')).OUTBOX_KEY,
  }
  m.store.paymentsStore.set({ session })
  return m
}

const tip = (requestId: string, more: object = {}) => ({
  requestId,
  userId: READER,
  articleId: 'article-1',
  passage: null,
  amountCents: 100,
  estimate: '1',
  createdAt: Date.now(),
  pressedFor: FIRST,
  load: m.load.pageLoad.mark(),
  meta: { articleTitle: '', writerName: '', href: null },
  ...more,
})
const put = (requestId: string, more?: object) =>
  m.outbox.pageOutbox().put(tip(requestId, more) as never, true)
const may = (at = Date.now(), reader = READER) =>
  m.results.mayBecomeTip(reader, at)
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
/** The one tip that stands in the outbox, as the engine gives it at its end. */
const standing = () => m.outbox.pageOutbox().list(READER)[0]!

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-30T00:00:00Z') })
  localStorage.clear()
  await openPage()
})
afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

describe('a press beside an earlier tip of its reader', () => {
  it('explains the wallet change without releasing the old press', () => {
    const down = Date.now()
    later(10)
    m.results.noteWalletChange(READER)
    expect(may(down)).toBe(false)
    expect(m.results.endedUnderPress(READER, down, '', '')).toBe(true)
    const alone = (at = down) => m.results.walletChangeOnly(READER, at, '', '')
    expect(alone()).toBe(true)
    expect(m.results.walletChangeOnly('someone-else', down, '', '')).toBe(false)
    expect(m.results.walletChangeOnly(READER, down, null, '')).toBe(false)
    later(10)
    expect(alone(Date.now())).toBe(false)
    expect(may()).toBe(true)
    m.results.forgetResults()
    expect(alone()).toBe(false)
  })

  it('still warns about an earlier tip when the wallet also changes', () => {
    const down = Date.now()
    later(5)
    const stood = JSON.stringify([tip('other')])
    m.results.noteWalletChange(READER)
    const only = (a = '', b = '') =>
      m.results.walletChangeOnly(READER, down, a, b)
    expect(only(stood)).toBe(false)
    expect(only('', stood)).toBe(false)
    put('other')
    expect(only()).toBe(false)
    m.results.noteResult(READER, ['other'], standing())
    m.outbox.pageOutbox().remove('other')
    later(10)
    m.results.noteWalletChange(READER)
    expect(only()).toBe(false)
    expect(may(down)).toBe(false)
  })

  it('may become a tip when there is none', () => {
    expect(may()).toBe(true)
  })

  it('may not while that tip is on its way, nor once it has ended', () => {
    put('tip-1')
    later(100)
    const during = Date.now()
    expect(may(during)).toBe(false)
    later(100)
    m.results.noteResult(READER, ['tip-1'])
    // Still in the outbox: the server's list takes it out later.
    expect(may(during)).toBe(false)
    expect(may()).toBe(false)
    m.outbox.pageOutbox().remove('tip-1')
    expect(may(during)).toBe(false)
  })

  it('may when it is made after the end, also when the end is said again', () => {
    put('tip-1')
    later(100)
    m.results.noteResult(READER, ['tip-1'], standing())
    later(100)
    const after = Date.now()
    expect(may(after)).toBe(true)
    later(100)
    // The server's answer, under a second id the tip has had.
    m.results.noteResult(READER, ['tip-1', 'tip-1b'], standing())
    expect(may(after)).toBe(true)
    put('tip-2')
    expect(may(after)).toBe(false)
  })

  it('may not across a new session of the same reader', () => {
    put('tip-1', { submit: { prepareId: 'p' } })
    m.store.paymentsStore.set({ session: NEXT })
    const during = Date.now()
    expect(may(during)).toBe(false)
    later(100)
    m.results.noteResult(READER, ['tip-1'])
    expect(may(during)).toBe(false)
  })

  it('may not on the page loaded again, until that page knows the end', async () => {
    put('tip-1')
    await openPage()
    const during = Date.now()
    expect(may(during)).toBe(false)
    later(100)
    m.outbox.pageOutbox().remove('tip-1')
    m.results.noteResult(READER, ['tip-1'])
    expect(may(during)).toBe(false)
    later(100)
    expect(may()).toBe(true)
  })

  it('may beside a tip that waits for its reader to press Send', () => {
    put('tip-1', { waiting: true })
    expect(may()).toBe(true)
    // Not signed, and pressed in the session before: nothing sends it.
    put('tip-2')
    m.store.paymentsStore.set({ session: NEXT })
    expect(may()).toBe(true)
  })

  it('may not beside an unsigned tip while no session of its reader is known', () => {
    put('tip-1')
    m.store.paymentsStore.set({ session: null })
    expect(may()).toBe(false)
  })

  it("may beside another reader's tip", () => {
    put('tip-1')
    m.results.noteResult(READER, ['tip-0'])
    expect(may(Date.now(), 'reader-b')).toBe(true)
  })
})

describe('what a control says of a press that was not sent', () => {
  const press = () =>
    m.actions.paymentsActions.queueTap('bar', {
      requestId: 'press-1',
      at: Date.now(),
      pair: FIRST,
    } as never)
  const said = () => m.store.paymentsStore.get().missedTaps.bar

  it('an earlier tip stopped it, when one is on its way at the press', () => {
    put('tip-1')
    press()
    expect(said()).toBe('earlier')
  })

  it('an earlier tip stopped it, when one shows while the press waits', () => {
    press()
    expect(said()).toBeUndefined()
    later(1_000)
    put('tip-1', { load: 'another tab' })
    vi.advanceTimersByTime(3_000)
    expect(said()).toBe('earlier')
  })

  it('an earlier tip stopped it, when the page is put away with one on its way', () => {
    press()
    put('tip-1', { load: 'another tab', submit: { prepareId: 'p' } })
    m.load.pageLoad.renew(true)
    expect(said()).toBe('earlier')
  })

  it('an earlier tip stopped it, when the amount is not offered and one is on its way', () => {
    press()
    const tap = m.store.paymentsStore.get().queuedTaps.bar!
    put('tip-1')
    m.actions.paymentsActions.missTap('bar', tap)
    expect(said()).toBe('earlier')
  })

  it('nothing was sent, when it only waited too long, or its page was put away', () => {
    press()
    vi.advanceTimersByTime(3_000)
    expect(said()).toBe(true)
    press()
    expect(said()).toBeUndefined()
    m.load.pageLoad.renew(true)
    expect(said()).toBe(true)
  })

  it('nothing was sent, when the earlier tip had its result before the press', () => {
    put('tip-1')
    m.results.noteResult(READER, ['tip-1'], standing())
    m.outbox.pageOutbox().remove('tip-1')
    later(100)
    press()
    vi.advanceTimersByTime(3_000)
    expect(said()).toBe(true)
  })

  it("nothing was sent, when the tip on its way is another reader's", () => {
    put('tip-1', { userId: 'reader-b', pressedFor: 'reader-b|session-1' })
    press()
    vi.advanceTimersByTime(3_000)
    expect(said()).toBe(true)
  })
})

describe('a request id that goes out a second time', () => {
  /** This page learned that the tip never left, and its id is kept for the
   * next press of that tip, on any tab of this session. */
  function neverLeft() {
    put('tip-1', { load: 'an earlier load' })
    later(100)
    const entry = m.outbox.pageOutbox().list(READER)[0]!
    m.outbox.pageOutbox().remove('tip-1')
    m.results.noteResult(READER, ['tip-1'], entry)
  }
  /** The next press goes out under it: `noteSent` as the engine says it of
   * its own tips; nothing says it of another tab's. */
  const here = () => {
    put('tip-1')
    m.results.noteSent(READER, 'tip-1')
  }
  const PLACES: [string, () => void][] = [
    ['here', here],
    [
      'here, once the page was put away and came back',
      () => {
        m.load.pageLoad.renew(true)
        m.load.pageLoad.renew()
        here()
      },
    ],
    ['in another tab', () => void put('tip-1', { load: 'another tab' })],
  ]
  /** The clock between the end and the next sending, and after it. */
  const CLOCKS: [string, number, number][] = [
    ['the clock runs on', 5_000, 100],
    ['the clock stands still', 0, 100],
    ['the clock is set back to the first press', -100, 201],
    [
      'the clock is set back by an hour, and right again',
      -3_600_000,
      3_601_000,
    ],
  ]

  it('one that ended and did not go out again holds nothing back', () => {
    neverLeft()
    later(1)
    expect(may()).toBe(true)
  })

  for (const [where, sends] of PLACES)
    for (const [clock, between, then] of CLOCKS) {
      it(`${where}, ${clock}: it is on its way, also by what stood there at the press`, () => {
        neverLeft()
        later(between)
        sends()
        later(then)
        expect(may()).toBe(false)
        const text = localStorage.getItem(m.outboxKey)
        m.outbox.pageOutbox().remove('tip-1')
        expect(m.results.mayBecomeTip(READER, Date.now(), text)).toBe(false)
      })

      it(`${where}, ${clock}: its own end is an end, once, and a press after it may`, () => {
        neverLeft()
        later(between)
        sends()
        later(then)
        const during = Date.now()
        later(100)
        m.results.noteResult(READER, ['tip-1'], standing())
        expect(may(during)).toBe(false)
        later(100)
        const after = Date.now()
        // Still in the outbox, then said again there and once it has left.
        expect(may(after)).toBe(true)
        later(100)
        m.results.noteResult(READER, ['tip-1', 'tip-1b'], standing())
        m.outbox.pageOutbox().remove('tip-1')
        later(100)
        m.results.noteResult(READER, ['tip-1'])
        expect(may(during)).toBe(false)
        expect(may(after)).toBe(true)
      })
    }

  it('here: refused and gone before the end is said, that is an end too', () => {
    neverLeft()
    later(100)
    here()
    later(100)
    const during = Date.now()
    later(100)
    m.outbox.pageOutbox().remove('tip-1')
    m.results.noteResult(READER, ['tip-1'])
    expect(may(during)).toBe(false)
    later(100)
    expect(may()).toBe(true)
  })

  it('an end known by the id alone does not say which: the press waits until it has left the outbox', () => {
    put('tip-1')
    later(100)
    m.results.noteResult(READER, ['tip-1'])
    later(100)
    expect(may()).toBe(false)
    m.outbox.pageOutbox().remove('tip-1')
    expect(may()).toBe(true)
  })
})

describe('a press that waits for the code, by what stood in the outbox as it was made', () => {
  const { stringify } = JSON
  const stood = () => localStorage.getItem(m.outboxKey) ?? ''
  const mayWith = (text: string | null, at = Date.now(), reader = READER) =>
    m.results.mayBecomeTip(reader, at, text)

  /** Another tab's tip stands as this page is pressed, and is gone before its
   * code is here. */
  async function goneBeforeTheCode(more: object = {}) {
    put('tip-1', more)
    await openPage()
    const at = Date.now()
    const text = stood()
    later(200)
    localStorage.removeItem(m.outboxKey)
    later(200)
    return { at, text }
  }

  it('is no tip when a tip of its reader stood there, also when that one is gone by now', async () => {
    const { at, text } = await goneBeforeTheCode()
    // With only what stands there now, nothing would hold it back.
    expect(may(at)).toBe(true)
    expect(mayWith(text, at)).toBe(false)
  })

  it('is one tip when it is made again after that', async () => {
    await goneBeforeTheCode()
    expect(mayWith(stood())).toBe(true)
  })

  it("is a tip when another reader's tip stood there", async () => {
    const { at, text } = await goneBeforeTheCode({ userId: 'reader-b' })
    expect(mayWith(text, at)).toBe(true)
    expect(mayWith(text, at, 'reader-b')).toBe(false)
  })

  it('is a tip when nothing stood there, and none while one is on its way by now', () => {
    expect(mayWith('')).toBe(true)
    expect(mayWith('[]')).toBe(true)
    put('tip-1')
    expect(mayWith('')).toBe(false)
  })

  it('is no tip when the browser refused the read: nobody knows', () => {
    expect(mayWith(null)).toBe(false)
  })

  it('a text that is no list of tips holds nothing back, as in the outbox', () => {
    for (const text of ['{', 'null', '7', '[null,{"requestId":1}]'])
      expect(mayWith(text), text).toBe(true)
  })

  it('a tip too old to be on its way holds nothing back, as in the outbox', () => {
    put('tip-1', { createdAt: Date.now() - m.outbox.OUTBOX_MAX_AGE_MS - 1 })
    expect(mayWith(stringify([tip('tip-1', { createdAt: 0 })]))).toBe(true)
  })

  it('is a tip beside one whose end this page knew before the press, or one that waits for its reader', () => {
    put('tip-1')
    later(100)
    m.results.noteResult(READER, ['tip-1'], standing())
    later(100)
    // The server's list has not taken it out yet.
    const text = stood()
    expect(text).toContain('tip-1')
    expect(mayWith(text)).toBe(true)
    expect(mayWith(stringify([tip('tip-2', { waiting: true })]))).toBe(true)
  })

  it('a tip that ended here after the press holds it back', () => {
    put('tip-1')
    later(100)
    const at = Date.now()
    const text = stood()
    later(100)
    m.results.noteResult(READER, ['tip-1'])
    m.outbox.pageOutbox().remove('tip-1')
    expect(mayWith(text, at)).toBe(false)
  })

  for (const stands of ['at the down', 'at the click'] as const)
    it(`a tip that stood ${stands} alone, and is gone by now: the text of that end stops the press, the other does not`, () => {
      const other = m.outbox.createOutbox()
      const goesOut = () =>
        other.put(tip('tip-1', { load: 'x' }) as never, true)
      if (stands === 'at the down') goesOut()
      later(100)
      const at = Date.now()
      const down = stood()
      later(100)
      if (stands === 'at the down') other.remove('tip-1')
      else goesOut()
      const up = stood()
      later(100)
      other.remove('tip-1')
      // Neither text alone answers for both ends: the press is asked for each.
      expect(mayWith(down, at)).toBe(stands === 'at the click')
      expect(mayWith(up, at)).toBe(stands === 'at the down')
    })
})

describe('a press on a ready button, held while a tip of its reader ends', () => {
  const stood = () => localStorage.getItem(m.outboxKey) ?? ''
  const ended = (
    { at, text }: { at: number; text: string | null },
    reader = READER
  ) => m.results.endedUnderPress(reader, at, text, stood())
  /** The finger goes down, and what stood in the outbox then. */
  const goesDown = () => ({ at: Date.now(), text: stood() })
  /** The outbox is written by another tab: this page is told nothing. */
  const otherTab = () => m.outbox.createOutbox()
  const elsewhere = (requestId: string, more?: object) =>
    otherTab().put(
      tip(requestId, { load: 'another tab', ...more }) as never,
      true
    )

  for (const held of [15, 50, 150, 900])
    it(`another tab's tip ends ${held} ms after the finger went down: no tip, and the next press is one`, () => {
      elsewhere('tip-1')
      later(100)
      const press = goesDown()
      later(held)
      otherTab().remove('tip-1')
      // What the press is asked now would let it through.
      expect(may(press.at)).toBe(true)
      expect(ended(press)).toBe(true)
      later(15)
      expect(ended(press)).toBe(true)
      expect(ended(goesDown())).toBe(false)
    })

  it('a tip that still stands holds nothing back here, in another tab or in this one', () => {
    elsewhere('tip-1')
    put('tip-2')
    later(100)
    const press = goesDown()
    later(900)
    expect(may(press.at)).toBe(false)
    expect(ended(press)).toBe(false)
  })

  it('a tip that still stands under a new id, or taken over by another tab, has not ended', () => {
    elsewhere('tip-1')
    later(100)
    const press = goesDown()
    later(100)
    const { createdAt, ...rest } = tip('tip-1b')
    localStorage.setItem(
      m.outboxKey,
      JSON.stringify([
        {
          ...rest,
          createdAt: createdAt - 200,
          load: 'another tab',
          originId: 'tip-1',
          taken: true,
        },
      ])
    )
    expect(ended(press)).toBe(false)
    otherTab().remove('tip-1b')
    expect(ended(press)).toBe(true)
  })

  for (const apart of [0, 1])
    it(`one of two tips, made ${apart} ms apart, ends: no tip`, () => {
      elsewhere('tip-1')
      later(apart)
      elsewhere('tip-2')
      later(100)
      const press = goesDown()
      later(100)
      otherTab().remove('tip-2')
      expect(ended(press)).toBe(true)
    })

  it('an id that ended and went out again under the finger is another sending: the first one ended', () => {
    elsewhere('tip-1')
    later(100)
    const press = goesDown()
    later(100)
    otherTab().remove('tip-1')
    elsewhere('tip-1')
    expect(ended(press)).toBe(true)
  })

  it('a tip of this page ends under the finger: no tip, also while it still stands in the outbox', () => {
    put('tip-1')
    later(100)
    const press = goesDown()
    later(100)
    m.results.noteResult(READER, ['tip-1'], standing())
    expect(ended(press)).toBe(true)
    m.outbox.pageOutbox().remove('tip-1')
    expect(ended(press)).toBe(true)
    // In the millisecond of the end nobody can say which came first.
    expect(ended(goesDown())).toBe(true)
    later(1)
    expect(ended(goesDown())).toBe(false)
  })

  it('a tip whose end this page knew before the press leaves the outbox under the finger: a tip', () => {
    put('tip-1')
    later(100)
    m.results.noteResult(READER, ['tip-1'], standing())
    later(100)
    const press = goesDown()
    expect(press.text).toContain('tip-1')
    later(100)
    m.outbox.pageOutbox().remove('tip-1')
    expect(ended(press)).toBe(false)
  })

  it('a tip that waited for its reader to press Send, and is given up under the finger, was not on its way', () => {
    put('tip-1', { waiting: true })
    later(100)
    const press = goesDown()
    later(100)
    m.outbox.pageOutbox().remove('tip-1')
    expect(ended(press)).toBe(false)
  })

  it("another reader's tip that ends holds nothing back", () => {
    elsewhere('tip-1', { userId: 'reader-b' })
    later(100)
    const press = goesDown()
    later(100)
    otherTab().remove('tip-1')
    expect(ended(press)).toBe(false)
    expect(ended(press, 'reader-b')).toBe(true)
  })

  it("another reader's entry under the same id, made in the same moment, does not stand for it", () => {
    elsewhere('tip-1')
    later(100)
    const press = goesDown()
    later(100)
    const others = [{ ...JSON.parse(press.text)[0], userId: 'reader-b' }]
    localStorage.setItem(m.outboxKey, JSON.stringify(others))
    expect(ended(press)).toBe(true)
    localStorage.setItem(m.outboxKey, press.text)
    expect(ended(press)).toBe(false)
  })

  it('a tip that goes out in another tab under the finger, and still stands, holds nothing back', () => {
    const press = goesDown()
    later(100)
    elsewhere('tip-1')
    expect(ended(press)).toBe(false)
  })

  it('no list, or a text that is none, names no tip', () => {
    for (const text of ['', '[]', '{', 'null', '7', '[null]'])
      expect(ended({ at: Date.now(), text }), text).toBe(false)
  })

  it("the browser refuses both reads, another tab's tip ends in between, and storage works again just after the click: no tip", () => {
    elsewhere('tip-1')
    later(100)
    const { at } = goesDown()
    later(100)
    otherTab().remove('tip-1')
    expect(m.results.endedUnderPress(READER, at, null, null)).toBe(true)
    // What would have let it out: nothing else knows of the other tip, and
    // the entry of this one is saved.
    expect(may(at)).toBe(true)
    expect(put('tip-2')).toBe(true)
  })

  for (const { refused, down, up, stops } of [
    { refused: 'at the down and at the click', down: 1, up: 1, stops: true },
    { refused: 'at the down alone', down: 1, up: 0, stops: true },
    { refused: 'at the click alone', down: 0, up: 1, stops: true },
    { refused: 'at neither', down: 0, up: 0, stops: false },
  ])
    for (const others of [false, true])
      it(`the browser refuses the read ${refused}, ${others ? "another tab's tip stands" : 'no tip stands'}: ${stops ? 'no tip' : 'a tip'}`, () => {
        if (others) elsewhere('tip-1')
        later(100)
        const press = goesDown()
        later(100)
        expect(
          m.results.endedUnderPress(
            READER,
            press.at,
            down ? null : press.text,
            up ? null : stood()
          )
        ).toBe(stops)
      })
})

// A first tip that Quilltip saved and sends by itself is in no outbox. The
// text of a press has this browser's record of it, on a line of its own after
// the outbox (hooks/read/useEarlyPress.ts `tipsStood`).
describe('a press while a first tip of its reader is saved, being saved, or held', () => {
  const { stringify } = JSON
  /** The record, as shell/firstTip.ts keeps it, pressed a minute ago. */
  const kept = (more: object = {}) => ({
    ...{ id: 'press-1', articleId: 'article-1', user: READER },
    at: Date.now() - 60_000,
    ...more,
  })
  const savedTip = (more: object = {}) =>
    kept({ saved: { endsAt: Date.now() + 1, path: '/a/b' }, ...more })
  const savingTip = (more: object = {}) =>
    kept({ saving: 'request-1', savingSince: Date.now() - 50_000, ...more })
  const heldTip = (more: object = {}) =>
    kept({
      held: { requestId: 'request-1', until: Date.now() + 60_000 },
      ...more,
    })
  const beside = (record: object, outbox = '') =>
    `${outbox}\n${stringify(record)}`
  const mayWith = (text: string, at = Date.now(), reader = READER) =>
    m.results.mayBecomeTip(reader, at, text)
  const ended = (down: string, up: string, at = Date.now()) =>
    m.results.endedUnderPress(READER, at, down, up)

  for (const [kind, make, its, other, field] of [
    ['a saved one', savedTip, 'press-1', 'request-1', { saving: 'request-1' }],
    ['one being saved', savingTip, 'request-1', 'press-1', {}],
    ['one that Quilltip holds', heldTip, 'request-1', 'press-1', {}],
  ] as const) {
    it(`${kind}: no tip, for good, when it began before that tip’s end is known here; the next one is, though the record still stands`, () => {
      const during = Date.now()
      const text = beside(make())
      expect(mayWith(text)).toBe(false)
      later(100)
      m.results.noteResult(READER, [its])
      expect(mayWith(text, during)).toBe(false)
      expect(ended(text, '', during)).toBe(true)
      later(100)
      expect(mayWith(text)).toBe(true)
      expect(ended(text, text)).toBe(false)
      expect(mayWith(text, during)).toBe(false)
    })

    it(`${kind}: it ends under its own id, not under the record’s other one`, () => {
      const text = beside(make({ id: 'press-1', ...field }))
      m.results.noteResult(READER, [other])
      later(100)
      expect(mayWith(text)).toBe(false)
      m.results.noteResult(READER, [its])
      later(100)
      expect(mayWith(text)).toBe(true)
    })

    it(`${kind}: a press on a ready button is no tip, whether the record stood at its beginning, at its click or at both`, () => {
      const text = beside(make())
      expect(ended(text, text)).toBe(true)
      expect(ended(text, '')).toBe(true)
      expect(ended('', text)).toBe(true)
      expect(ended('', '')).toBe(false)
    })

    it(`${kind}: another reader’s stops nothing`, () => {
      const text = beside(make({ user: 'reader-b' }))
      expect(mayWith(text)).toBe(true)
      expect(ended(text, text)).toBe(false)
      expect(mayWith(text, Date.now(), 'reader-b')).toBe(false)
    })

    it(`${kind}: the end of another reader’s tip under the same id is not its end`, () => {
      m.results.noteResult('reader-b', [its])
      later(100)
      expect(mayWith(beside(make()))).toBe(false)
    })

    it(`${kind}: judged by the text of the press alone, never by the record as it is now`, () => {
      localStorage.setItem('qt:first-tip:started', stringify(make()))
      expect(may()).toBe(true)
      expect(mayWith('')).toBe(true)
      expect(ended('', '')).toBe(false)
      localStorage.clear()
      expect(mayWith(beside(make()))).toBe(false)
    })
  }

  it('still warns for a held first tip even after a change of wallet', () => {
    const down = Date.now()
    const text = beside(heldTip())
    later(10)
    m.results.noteWalletChange(READER)
    expect(m.results.walletChangeOnly(READER, down, text, '')).toBe(false)
    expect(m.results.walletChangeOnly(READER, down, '', text)).toBe(false)
  })

  it('one being saved counts for ten minutes from its press, by the time of the later press: one made in that time stays no tip', () => {
    const TEN = m.results.SAVING_COUNTS_MS
    for (const saving of ['request-1', true]) {
      const began = Date.now()
      const text = beside(savingTip({ at: began, saving }))
      later(TEN)
      const last = Date.now()
      expect(mayWith(text), String(saving)).toBe(false)
      later(1)
      expect(mayWith(text), String(saving)).toBe(true)
      expect(ended(text, text), String(saving)).toBe(false)
      expect(mayWith(text, last), String(saving)).toBe(false)
    }
  })

  it('it counts for as long as a page that loads again asks for it', async () => {
    const { GIFT_WAIT_MS } = await import('../../shell/firstTip')
    expect(m.results.SAVING_COUNTS_MS).toBe(GIFT_WAIT_MS)
  })

  it('a saved one counts for as long as its record stands, also past its own seven days', () => {
    const text = beside(savedTip({ saved: { endsAt: Date.now() - 1 } }))
    later(30 * 24 * 3_600_000)
    expect(mayWith(text)).toBe(false)
  })

  it('a held one counts until its end is known, also long past the end of its hold', () => {
    const text = beside(heldTip())
    later(30 * 24 * 3_600_000)
    expect(mayWith(text)).toBe(false)
    expect(ended(text, text)).toBe(true)
    m.results.noteResult(READER, ['request-1'])
    later(1)
    expect(mayWith(text)).toBe(true)
  })

  it('a held one is let go unsigned, and its request goes out as an ordinary tip: a press beside that tip waits for its end too', () => {
    const during = Date.now()
    const text = beside(heldTip())
    m.results.noteResult(READER, ['request-1'])
    later(100)
    m.results.noteSent(READER, 'request-1')
    put('request-1')
    const outbox = localStorage.getItem(m.outboxKey)!
    expect(mayWith(text, during)).toBe(false)
    expect(mayWith(outbox)).toBe(false)
    later(100)
    m.results.noteResult(READER, ['request-1'], standing())
    m.outbox.pageOutbox().remove('request-1')
    expect(mayWith(outbox)).toBe(false)
    later(100)
    expect(mayWith('')).toBe(true)
  })

  it('a clock set back since its press makes it no older: it still counts', () => {
    expect(mayWith(beside(savingTip({ at: Date.now() + 3_600_000 })))).toBe(
      false
    )
  })

  it('beside a tip of the outbox: that tip stops the press too, once the first tip has its end', () => {
    put('tip-1')
    const outbox = localStorage.getItem(m.outboxKey)!
    m.outbox.pageOutbox().remove('tip-1')
    m.results.noteResult(READER, ['press-1'])
    later(100)
    const text = beside(savedTip(), outbox)
    expect(mayWith(text)).toBe(false)
    // It left the outbox under the finger.
    expect(ended(text, beside(savedTip()))).toBe(true)
    // It still stands there: a press beside it is a tip of its own.
    expect(ended(text, text)).toBe(false)
  })

  it('a record of an account that is opening, or a text that is none, stops nothing', () => {
    for (const record of [
      kept(),
      kept({ saving: undefined, held: undefined }),
      kept({ askedAt: Date.now() }),
      {},
    ])
      expect(mayWith(beside(record)), stringify(record)).toBe(true)
    for (const text of ['\n', '\n{', '\nnull', '\n7', '\n[]', '\n""'])
      expect(mayWith(text), text).toBe(true)
  })
})
