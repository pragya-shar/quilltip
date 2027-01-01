// @vitest-environment happy-dom
/**
 * The words of an unanswered tip (the article's title, the writer's name, the
 * line) belong to the reader who pressed it. The real `PaymentsShell`, over a
 * stand-in sign-in state: once the page knows who is here, everybody else's
 * entries in this browser have none, and the entries themselves stay. A first
 * tip that was stopped before it was signed goes whole: only its own session
 * could press it again. This tab's warning about a wallet tip goes too, and a
 * wallet tip that can still arrive stays with no account in it, on pages with
 * no tip bar as well.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PaymentsShell } from '../../components/payments/PaymentsShell'
import {
  REJECTED_TOKEN_WAIT_MS,
  refreshKey,
} from '../../lib/auth/rejectedToken'
import {
  createOutbox,
  pressedOn,
  type OutboxEntry,
} from '../../lib/payments/outbox'
import { leftTips } from '../../lib/payments/leftTips'
import { paymentsStore } from '../../lib/payments/store'
import { A, A_AGAIN, B, storageEvent, writeToken } from './sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const auth = vi.hoisted(() => ({ isAuthenticated: false, isLoading: true }))
vi.mock('convex/react', () => ({ useConvexAuth: () => ({ ...auth }) }))
vi.mock('next/navigation', () => ({ usePathname: () => '/' }))
vi.mock('../../components/payments/PaymentsEngine', () => ({
  PaymentsEngine: () => null,
}))

const NEW = 'quilltip-balance-tips'
const OLD = 'quilltip-balance-outbox'
const LOAD = 'the-load-it-was-pressed-on'

let root: Root | null = null
/** What the page's sign-in library says, and the token beside it. */
async function page(
  says: 'loading' | 'signed-in' | 'signed-out',
  token?: string | null
) {
  if (token !== undefined) writeToken(token)
  auth.isLoading = says === 'loading'
  auth.isAuthenticated = says === 'signed-in'
  root ??= createRoot(document.createElement('div'))
  await act(async () => root!.render(h(PaymentsShell)))
}
async function reload() {
  await act(async () => root?.unmount())
  root = null
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
}
afterEach(async () => {
  vi.useRealTimers()
  await reload()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

const tip = (pair: string, over: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: `tip-of-${pair}`,
  userId: pair.split('|')[0]!,
  pressedFor: pair,
  articleId: 'article',
  passage: { text: `line of ${pair}`, startOffset: 3, endOffset: 9 },
  amountCents: 100,
  estimate: '1',
  createdAt: Date.now(),
  load: LOAD,
  payTo: `address for ${pair}`,
  shareCode: `code of ${pair}`,
  meta: {
    articleTitle: `title of ${pair}`,
    writerName: `writer of ${pair}`,
    href: `/writer/of/${pair}`,
  },
  ...over,
})
const signedBy = (pair: string) =>
  ({
    prepareId: 'prepared',
    receipt: {},
    signature: 'signature',
    shareCode: `code of ${pair}`,
  }) as unknown as NonNullable<OutboxEntry['submit']>
/** Tips of A, one of them signed, and one an earlier version wrote. */
function tipsOfA() {
  const outbox = createOutbox()
  outbox.put(tip(A))
  outbox.put(tip(A, { requestId: 'signed', submit: signedBy(A) }))
  window.localStorage.setItem(
    OLD,
    JSON.stringify([tip(A, { requestId: 'earlier', load: undefined })])
  )
}
const stored = () =>
  `${window.localStorage.getItem(NEW)}${window.localStorage.getItem(OLD)}`
const WORDS = [
  'title of',
  'writer of',
  'line of',
  '/writer/',
  'address for',
  'code of',
]
const wordsOf = (pair: string) =>
  WORDS.filter((word) =>
    stored().includes(
      word === '/writer/' ? `/writer/of/${pair}` : `${word} ${pair}`
    )
  )
const idsOf = (pair: string) =>
  createOutbox()
    .list(pair.split('|')[0]!)
    .map(({ requestId }) => requestId)
const ALL_OF_A = [`tip-of-${A}`, 'signed', 'earlier']

/** Every tip of A is there with what its outcome needs, and no page sends it. */
function onlyForItsOutcome() {
  expect(wordsOf(A)).toEqual([])
  expect(idsOf(A)).toEqual(ALL_OF_A)
  for (const entry of createOutbox().list('user-a')) {
    expect(entry).toMatchObject({
      articleId: 'article',
      amountCents: 100,
      passage: { text: '', startOffset: 3, endOffset: 9 },
    })
    expect(pressedOn(entry, LOAD)).toBe(false)
  }
  expect(createOutbox().list('user-a')[1]!.submit).toEqual({
    prepareId: 'prepared',
    receipt: {},
    signature: 'signature',
  })
}

describe('the words of a tip go, and the tip stays,', () => {
  it('when nobody is signed in', async () => {
    tipsOfA()
    await page('loading')
    // Not before the page knows.
    expect(wordsOf(A)).toEqual(WORDS)
    await page('signed-out')
    await vi.waitFor(onlyForItsOutcome)
  })

  it('when another account is signed in, whose own tip keeps its words', async () => {
    tipsOfA()
    createOutbox().put(tip(B))
    await page('loading', B)
    expect(wordsOf(A)).toEqual(WORDS)
    await page('signed-in')
    await vi.waitFor(() => expect(wordsOf(A)).toEqual([]))
    expect(wordsOf(B)).toEqual(WORDS)
    const own = createOutbox().list('user-b')
    expect(own).toEqual([{ ...tip(B), createdAt: own[0]!.createdAt }])
    expect(pressedOn(own[0]!, LOAD)).toBe(true)
    expect(idsOf(A)).toEqual(ALL_OF_A)
  })

  it('and none of them comes back with the same account', async () => {
    tipsOfA()
    await page('signed-out')
    await vi.waitFor(() => expect(wordsOf(A)).toEqual([]))
    await reload()
    await page('signed-in', A_AGAIN)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    onlyForItsOutcome()
  })

  it('when only an earlier version stored one here', async () => {
    window.localStorage.setItem(OLD, JSON.stringify([tip(A)]))
    await page('signed-in', B)
    await vi.waitFor(() => expect(wordsOf(A)).toEqual([]))
    expect(idsOf(A)).toEqual([`tip-of-${A}`])
  })

  it('when another tab signs another account in', async () => {
    tipsOfA()
    await page('signed-in', A)
    expect(wordsOf(A)).toEqual(WORDS)
    await act(async () => {
      writeToken(B)
      storageEvent()
    })
    await vi.waitFor(onlyForItsOutcome)
  })
})

describe('a first tip that was stopped before it was signed', () => {
  const LEFT = 'qt:first-tip:left'
  const leave = (pair: string) =>
    leftTips.leave(pair, {
      requestId: `left-by-${pair}`,
      articleId: 'article',
      amountCents: 100,
      highlight: { text: `line of ${pair}`, startOffset: 3, endOffset: 9 },
      madeAt: { wall: Date.now(), steady: null },
    })
  it.each([
    ['nobody', 'signed-out', null, false],
    ['another account', 'signed-in', B, false],
    ['its own session', 'signed-in', A, true],
  ] as const)(
    'with %s here, alone in the browser',
    async (_name, says, token, stays) => {
      leave(A)
      await page('loading', token)
      expect(window.localStorage.getItem(LEFT)).toContain(`line of ${A}`)
      await page(says)
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50))
      })
      expect(!!window.localStorage.getItem(LEFT)).toBe(stays)
      expect(leftTips.has(A, `left-by-${A}`)).toBe(stays)
    }
  )
})

describe('this tab’s wallet tip', () => {
  const KEY = 'quilltip.walletTip.v1'
  const NOTE = { unconfirmed: true, reader: 'user-a' }
  const TIP = {
    requestId: 'wallet-tip',
    observerKey: 'd'.repeat(64),
    articleId: 'article',
    submissionId: 'sub-1',
    txHash: 'hash-1',
    maxTime: Math.floor(Date.now() / 1000) + 300,
    clockOffsetMs: 0,
    line: null,
    amountCents: 100,
    startedAt: Date.now(),
    reader: 'user-a',
  }
  const keep = (value: object) =>
    window.sessionStorage.setItem(KEY, JSON.stringify(value))
  const kept = () => JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null')
  const settled = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

  it.each([
    ['nobody', 'signed-out', null, null, { ...TIP, reader: '' }],
    ['another account', 'signed-in', B, null, { ...TIP, reader: '' }],
    ['its own reader', 'signed-in', A, NOTE, TIP],
  ] as const)(
    'with %s here, alone in the browser',
    async (_who, says, token, note, tip) => {
      for (const [before, after] of [
        [NOTE, note],
        [TIP, tip],
      ]) {
        keep(before!)
        await page('loading', token)
        await settled()
        // Not before the page knows.
        expect(kept()).toEqual(before)
        await page(says)
        await settled()
        expect(kept()).toEqual(after)
        await reload()
      }
    }
  )

  // No page with a tip bar was open in between.
  it('a session that ended, and the same person signed in again: gone', async () => {
    keep(NOTE)
    await page('signed-out', null)
    await settled()
    await reload()
    await page('signed-in', A_AGAIN)
    await settled()
    expect(kept()).toBeNull()
  })
})

describe('the words of a tip stay', () => {
  it.each([A, A_AGAIN])(
    'for the reader who pressed it, after a reload as %s',
    async (pair) => {
      tipsOfA()
      const before = stored()
      await page('loading', pair)
      await page('signed-in')
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50))
      })
      expect(stored()).toBe(before)
    }
  )

  it('for a reader who signs in while the page still reads that nobody is here', async () => {
    createOutbox().put(tip(B))
    auth.isLoading = false
    auth.isAuthenticated = false
    root = createRoot(document.createElement('div'))
    act(() => root!.render(h(PaymentsShell)))
    // Another tab signed A in, and A pressed there.
    writeToken(A)
    createOutbox().put(tip(A))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(wordsOf(A)).toEqual(WORDS)
  })
})

describe('a page that reads signed out with a token stored', () => {
  it('knows that nobody is here once the token it rejects is gone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    tipsOfA()
    await page('signed-out', A)
    expect(wordsOf(A)).toEqual(WORDS)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REJECTED_TOKEN_WAIT_MS)
    })
    await vi.waitFor(onlyForItsOutcome)
  })

  it('does not know it while the session may still be renewed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    tipsOfA()
    window.localStorage.setItem(refreshKey()!, 'refresh')
    await page('signed-out', A)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REJECTED_TOKEN_WAIT_MS * 3)
    })
    expect(wordsOf(A)).toEqual(WORDS)
  })
})

it('a browser with no tips stored is only looked at', async () => {
  const load = vi.fn()
  vi.doMock('@/lib/payments/outbox', () => {
    load()
    return {}
  })
  window.localStorage.setItem(NEW, '[]')
  vi.resetModules()
  try {
    const fresh = await import('../../components/payments/PaymentsShell')
    auth.isLoading = false
    auth.isAuthenticated = false
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(h(fresh.PaymentsShell)))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(load).not.toHaveBeenCalled()
  } finally {
    vi.doUnmock('@/lib/payments/outbox')
    vi.resetModules()
  }
})
