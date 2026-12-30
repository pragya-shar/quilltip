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
    m.results.noteResult(READER, ['tip-1'])
    later(100)
    const after = Date.now()
    expect(may(after)).toBe(true)
    later(100)
    // The server's answer, under a second id the tip has had.
    m.results.noteResult(READER, ['tip-1', 'tip-1b'])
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
