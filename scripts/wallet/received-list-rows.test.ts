// @vitest-environment happy-dom
/**
 * The wallet tip history keeps every paid row the reads return (#707):
 * - a tip on an article that is no longer published stays, with its stored
 *   title as plain text, "No longer published", and no article link;
 * - when a received read returns its limit, a note says the list holds the
 *   latest tips and points to the earnings figures, which count every tip.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useTipActivity } from '../../hooks/convex/useTipActivity'
import { WalletActivityView } from '../../components/dashboard/WalletActivityView'
import { RECEIVED_READ_LIMIT } from '../../lib/account/tipActivity'
import { LIST_LIMIT } from '../../convex/lib/tipReads'
import { receivedLimitNote, TIP_HISTORY } from '../../lib/copy/tip-history'

const reads: Record<string, unknown[] | undefined> = {}
vi.mock('convex/react', () => ({
  useQuery: (ref: unknown) => reads[String(ref)],
}))
vi.mock('@/convex/_generated/api', () => {
  const ref = (path: string): unknown =>
    new Proxy(
      {},
      {
        get: (_, key) =>
          key === Symbol.toPrimitive || key === 'toString'
            ? () => path
            : ref(path ? `${path}.${String(key)}` : String(key)),
      }
    )
  return { api: ref('') }
})
vi.mock('@/components/providers/AuthContext', () => ({
  useAuth: () => ({
    user: { _id: 'me' },
    isAuthenticated: true,
    isLoading: false,
  }),
}))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const PUBLISHED = { title: 'An essay', slug: 'essay', authorUsername: 'w' }
let next = 0
const row = (o: Record<string, unknown>) => ({
  _id: `row-${next++}`,
  status: 'CONFIRMED',
  channel: 'direct',
  createdAt: 1_700_000_000_000 + next,
  amountCents: 10,
  contractVersion: 'v2',
  stellarNetwork: 'TESTNET',
  sourceArticle: PUBLISHED,
  articleTitle: 'An essay',
  ...o,
})
const received = (o: Record<string, unknown> = {}) =>
  row({ tipperId: 'r', authorId: 'me', tipperName: 'A reader', ...o })
const sent = (o: Record<string, unknown> = {}) =>
  row({ tipperId: 'me', authorId: 'w', authorName: 'A writer', ...o })
const passage = (o: Record<string, unknown> = {}) =>
  received({ highlightText: 'words', highlightId: 'h', ...o })

type Ready = Extract<ReturnType<typeof useTipActivity>, { status: 'ready' }>
function activity(): Ready {
  let result: ReturnType<typeof useTipActivity> | null = null
  function Probe() {
    result = useTipActivity()
    return null
  }
  const probeRoot = createRoot(document.createElement('div'))
  act(() => probeRoot.render(createElement(Probe)))
  act(() => probeRoot.unmount())
  expect(result!.status).toBe('ready')
  return result! as Ready
}

let root: Root
let container: HTMLElement
beforeEach(() => {
  reads['tips.getUserSentTips'] = []
  reads['tips.getUserReceivedTips'] = []
  reads['highlightTips.getByTipper'] = []
  reads['highlightTips.getByAuthor'] = []
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

function show(ready: Ready) {
  act(() =>
    root.render(
      // As the wallet page renders it, with no tab.
      createElement(WalletActivityView, { activity: ready, tab: null })
    )
  )
}
const text = () => container.textContent ?? ''
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === name
  )!

describe('tips on an article that is no longer published (#707)', () => {
  beforeEach(() => {
    reads['tips.getUserReceivedTips'] = [
      received({ sourceArticle: null, articleTitle: 'A withdrawn essay' }),
      received(),
    ]
    reads['highlightTips.getByAuthor'] = [
      passage({ sourceArticle: null, articleTitle: 'A withdrawn essay' }),
    ]
    reads['tips.getUserSentTips'] = [
      sent({ sourceArticle: null, articleTitle: 'A removed piece' }),
    ]
  })

  it('stay in the history, received and sent, with no article link', () => {
    const { items } = activity()
    expect(items).toHaveLength(4)
    const gone = items.filter((item) => item.articleHref === null)
    expect(
      gone.map((item) => [item.direction, item.kind, item.articleTitle]).sort()
    ).toEqual([
      ['received', 'article', 'A withdrawn essay'],
      ['received', 'passage', 'A withdrawn essay'],
      ['sent', 'article', 'A removed piece'],
    ])
  })

  it('show the stored title as plain text and say they are no longer published', () => {
    show(activity())
    const rows = [...container.querySelectorAll('.account-tip-row')]
    expect(rows).toHaveLength(4)
    const labelled = rows.filter((r) =>
      r.textContent?.includes(TIP_HISTORY.unpublished)
    )
    expect(labelled).toHaveLength(3)
    for (const r of labelled) expect(r.querySelector('a')).toBeNull()
    // The row's one control names the state too, in the label's words.
    expect(
      labelled
        .map((r) => r.querySelector('button')!.getAttribute('aria-label'))
        .sort()
    ).toEqual([
      `Receipt for A removed piece, to A writer. ${TIP_HISTORY.unpublished}`,
      `Receipt for A withdrawn essay, from A reader. ${TIP_HISTORY.unpublished}`,
      `Receipt for A withdrawn essay, from A reader. ${TIP_HISTORY.unpublished}`,
    ])
    expect(text()).toContain('A withdrawn essay')
    expect(text()).toContain('A removed piece')
    // The published row has no such label.
    const published = rows.find(
      (r) => !r.textContent?.includes(TIP_HISTORY.unpublished)
    )!
    expect(published.textContent).toContain('An essay')
    expect(published.querySelector('button')!.getAttribute('aria-label')).toBe(
      'Receipt for An essay, from A reader'
    )
  })

  it('open a receipt that says so and offers no article link', () => {
    reads['tips.getUserReceivedTips'] = [
      received({ sourceArticle: null, articleTitle: 'A withdrawn essay' }),
    ]
    reads['highlightTips.getByAuthor'] = []
    reads['tips.getUserSentTips'] = []
    show(activity())
    act(() => {
      container
        .querySelector<HTMLButtonElement>('.account-tip-row button')!
        .click()
    })
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('A withdrawn essay')
    expect(dialog.textContent).toContain(TIP_HISTORY.unpublished)
    expect(dialog.textContent).not.toContain('Read article')
  })

  it('a receipt for a published article keeps its link and no label', () => {
    reads['tips.getUserReceivedTips'] = [received()]
    reads['highlightTips.getByAuthor'] = []
    reads['tips.getUserSentTips'] = []
    show(activity())
    act(() => {
      container
        .querySelector<HTMLButtonElement>('.account-tip-row button')!
        .click()
    })
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Read article')
    expect(dialog.textContent).not.toContain(TIP_HISTORY.unpublished)
  })
})

describe('a received list at its read limit (#707)', () => {
  const many = (n: number, make: typeof received) =>
    Array.from({ length: n }, () => make())

  it('uses the server limit', () => {
    expect(RECEIVED_READ_LIMIT).toBe(LIST_LIMIT)
  })

  it('at the limit: the note names the limit and links to the earnings', () => {
    reads['tips.getUserReceivedTips'] = many(RECEIVED_READ_LIMIT, received)
    reads['tips.getUserSentTips'] = [sent()]
    const ready = activity()
    expect(ready.receivedAtLimit).toEqual({ articles: true, passages: false })
    show(ready)
    const note = container.querySelector('.account-history-limit')!
    expect(note.textContent).toBe(
      `This list has your latest ${RECEIVED_READ_LIMIT} received tips on articles. Your earnings count every tip. ${TIP_HISTORY.earningsLink}`
    )
    expect(note.querySelector('a')!.getAttribute('href')).toBe(
      '/dashboard/stats'
    )
    // Also under Received, not under Sent.
    act(() => button('Received').click())
    expect(container.querySelector('.account-history-limit')).not.toBeNull()
    act(() => button('Sent').click())
    expect(container.querySelectorAll('.account-tip-row')).toHaveLength(1)
    expect(container.querySelector('.account-history-limit')).toBeNull()
  })

  it('below the limit: no note', () => {
    reads['tips.getUserReceivedTips'] = many(RECEIVED_READ_LIMIT - 1, received)
    reads['highlightTips.getByAuthor'] = many(RECEIVED_READ_LIMIT - 1, passage)
    const ready = activity()
    expect(ready.receivedAtLimit).toEqual({ articles: false, passages: false })
    show(ready)
    expect(container.querySelector('.account-history-limit')).toBeNull()
    expect(text()).not.toContain('Your earnings count every tip')
  })

  it('passages at the limit, and both', () => {
    reads['highlightTips.getByAuthor'] = many(RECEIVED_READ_LIMIT, passage)
    expect(activity().receivedAtLimit).toEqual({
      articles: false,
      passages: true,
    })
    reads['tips.getUserReceivedTips'] = many(RECEIVED_READ_LIMIT, received)
    expect(activity().receivedAtLimit).toEqual({
      articles: true,
      passages: true,
    })
  })

  it('words each case, with the number from the limit', () => {
    expect(receivedLimitNote(7, { articles: false, passages: false })).toBe(
      null
    )
    expect(receivedLimitNote(7, { articles: false, passages: true })).toBe(
      'This list has your latest 7 received tips on passages. Your earnings count every tip.'
    )
    expect(receivedLimitNote(7, { articles: true, passages: true })).toBe(
      'This list has your latest 7 received tips on articles and your latest 7 on passages. Your earnings count every tip.'
    )
  })

  it('sent rows at the same count do not raise the note', () => {
    reads['tips.getUserSentTips'] = many(RECEIVED_READ_LIMIT, sent)
    expect(activity().receivedAtLimit).toEqual({
      articles: false,
      passages: false,
    })
  })
})
