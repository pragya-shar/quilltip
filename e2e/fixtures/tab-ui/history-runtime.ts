/**
 * Stand-ins for the wallet page's tip history (#706, #707): `convex/react`,
 * the generated `api` and `AuthContext`, so the real `WalletActivity` runs
 * `useTipActivity` and `normalizeTipActivity` over the four tip reads. The
 * rows have the shape the reads return (convex/tips.ts, highlightTips.ts):
 * the tip record, its `sourceArticle`, and for received rows the `tipper`.
 *
 * `?state=` picks the data:
 * - `full`: every kind, sent and received, and more than 20 rows. Two tab
 *   rows that were never accepted (PREPARED, EXPIRED) are in the sent read
 *   on purpose: the server leaves them out since #739 (unit-tested in
 *   scripts/tips/tip-reads.test.ts); here the client's own guard must too.
 * - `empty`: no tips.
 * - `unpublished`: the `full` data plus three tips on articles that are no
 *   longer published (no `sourceArticle`): a received article tip, a
 *   received passage tip and a sent tip (#707).
 * - `limit`: the received articles read returns its limit of 100 rows, with
 *   the `full` sent rows (#707).
 * - `loading`: the reads never answer, as with an unreachable backend.
 * - `error`: the received read fails.
 * - `slow`: the `full` data, but the received articles read has not answered
 *   (#830). `window.__history.answer()` answers it, `fail()` fails it. With
 *   `&answer=retry` it answers only a second subscription: what "Try again"
 *   gets when it really asks again.
 * `pend()` puts the slow read back to waiting, as a read that loses its
 * answer. `&tab=stalled`: the reader's tab read never answers.
 * `window.__history.switchAccount()` signs in as another account; each read
 * first returns the previous account's cached rows for one render, as a
 * Convex cache can, then the new account's own.
 * `window.__history.subscriptions` counts each read's subscriptions.
 * Nothing is sent to a network.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { TipActivitySources } from '../../../lib/account/tipActivity'

const USER = 'qa-user'
const OTHER = 'qa-other'
const params = new URLSearchParams(location.search)
const state = params.get('state') ?? 'full'
const answerOnRetry = params.get('answer') === 'retry'
const tabStalled = params.get('tab') === 'stalled'

/** `api.a.b` is a reference whose string form is "a.b". */
function reference(path: string): unknown {
  return new Proxy(
    {},
    {
      get: (_, key) =>
        key === Symbol.toPrimitive || key === 'toString'
          ? () => path
          : reference(path ? `${path}.${String(key)}` : String(key)),
    }
  )
}
export const api: unknown = reference('')

/** Newest first: row i was made i hours before T0. */
const T0 = Date.UTC(2026, 10, 29, 12, 0, 0)
const at = (hoursAgo: number) => T0 - hoursAgo * 3_600_000

type Row = Record<string, unknown>
const source = (title: string, slug: string, authorUsername: string) => ({
  sourceArticle: { title, slug, authorUsername },
  articleTitle: title,
})
const v2 = (o: Row): Row => ({
  contractVersion: 'v2',
  stellarNetwork: 'TESTNET',
  amountUsdSuspicious: false,
  ...o,
})

/** The reader's own tips to writers. */
const sent: Row[] = [
  v2({
    _id: 'sent-direct',
    tipperId: USER,
    authorId: 'ada',
    authorName: 'Ada Lovelace',
    tipperName: 'QA Reader',
    status: 'CONFIRMED',
    channel: 'direct',
    createdAt: at(1),
    amountCents: 50,
    stellarAmountXlm: '5',
    ...source('The quiet economics of attention', 'quiet-economics', 'ada'),
  }),
  v2({
    _id: 'sent-batch',
    tipperId: USER,
    authorId: 'grace',
    authorName: 'Grace Hopper',
    tipperName: 'QA Reader',
    status: 'CONFIRMED',
    channel: 'batch',
    createdAt: at(3),
    amountCents: 25,
    stellarAmountXlm: '2.5',
    ...source('Notes on slow reading', 'slow-reading', 'grace'),
  }),
  v2({
    _id: 'sent-tab-accepted',
    tipperId: USER,
    authorId: 'ada',
    authorName: 'Ada Lovelace',
    tipperName: 'QA Reader',
    status: 'ACCEPTED',
    channel: 'tab',
    createdAt: at(4),
    amountCents: 10,
    ...source('Why marginalia matter', 'marginalia', 'ada'),
  }),
  v2({
    _id: 'sent-tab-settled',
    tipperId: USER,
    authorId: 'grace',
    authorName: 'Grace Hopper',
    tipperName: 'QA Reader',
    status: 'SETTLED',
    channel: 'tab',
    createdAt: at(5),
    amountCents: 10,
    grossBaseUnits: '10000000',
    ...source('A field guide to footnotes', 'footnotes', 'grace'),
  }),
  // Never accepted: must not show anywhere, nor in the count (#706, #739).
  v2({
    _id: 'sent-tab-prepared',
    tipperId: USER,
    authorId: 'ada',
    authorName: 'Ada Lovelace',
    tipperName: 'QA Reader',
    status: 'PREPARED',
    channel: 'tab',
    createdAt: at(0.5),
    amountCents: 99,
    ...source('Unsent prepared tip', 'unsent-prepared', 'ada'),
  }),
  v2({
    _id: 'sent-tab-expired',
    tipperId: USER,
    authorId: 'grace',
    authorName: 'Grace Hopper',
    tipperName: 'QA Reader',
    status: 'EXPIRED',
    channel: 'tab',
    createdAt: at(2.5),
    amountCents: 98,
    ...source('Unsent expired tip', 'unsent-expired', 'grace'),
  }),
]

const sentPassages: Row[] = [
  v2({
    _id: 'sent-passage',
    tipperId: USER,
    authorId: 'ada',
    authorName: 'Ada Lovelace',
    tipperName: 'QA Reader',
    status: 'CONFIRMED',
    channel: 'direct',
    createdAt: at(2),
    amountCents: 30,
    highlightText: 'The margin is where a reader argues back.',
    highlightId: 'highlight-1',
    ...source('Letters to a young editor', 'young-editor', 'ada'),
  }),
]

const tipper = { name: 'Lin Reader', username: 'lin' }
/** Tips to the user's own writing. */
const received: Row[] = [
  v2({
    _id: 'received-direct',
    tipperId: 'lin',
    authorId: USER,
    tipperName: 'Lin Reader',
    authorName: 'QA Reader',
    tipper,
    status: 'CONFIRMED',
    channel: 'direct',
    createdAt: at(6),
    amountCents: 40,
    stellarAmountXlm: '4',
    ...source('My first essay', 'first-essay', 'qa'),
  }),
  v2({
    _id: 'received-tab-settled',
    tipperId: 'lin',
    authorId: USER,
    tipperName: 'Lin Reader',
    authorName: 'QA Reader',
    tipper,
    status: 'SETTLED',
    channel: 'tab',
    createdAt: at(7),
    amountCents: 10,
    grossBaseUnits: '10000000',
    ...source('My second essay', 'second-essay', 'qa'),
  }),
  // Older received tips, so the list has more than 20 rows (Show more).
  ...Array.from({ length: 18 }, (_, i) =>
    v2({
      _id: `received-old-${i + 1}`,
      tipperId: 'lin',
      authorId: USER,
      tipperName: 'Lin Reader',
      authorName: 'QA Reader',
      tipper,
      status: 'CONFIRMED',
      channel: 'direct',
      createdAt: at(24 * (i + 1)),
      amountCents: 5,
      ...source(`Older essay ${i + 1}`, `older-${i + 1}`, 'qa'),
    })
  ),
]

const receivedPassages: Row[] = [
  v2({
    _id: 'received-passage',
    tipperId: 'lin',
    authorId: USER,
    tipperName: 'Lin Reader',
    authorName: 'QA Reader',
    tipper,
    status: 'CONFIRMED',
    channel: 'direct',
    createdAt: at(8),
    amountCents: 20,
    highlightText: 'Every sentence is a small promise.',
    highlightId: 'highlight-2',
    ...source('My third essay', 'third-essay', 'qa'),
  }),
]

/** Tips on articles no longer published: the reads give no `sourceArticle`. */
const gone = (title: string) => ({ sourceArticle: null, articleTitle: title })
const unpublishedReceived = v2({
  _id: 'received-unpublished',
  tipperId: 'lin',
  authorId: USER,
  tipperName: 'Lin Reader',
  authorName: 'QA Reader',
  tipper,
  status: 'CONFIRMED',
  channel: 'direct',
  createdAt: at(0.25),
  amountCents: 35,
  stellarAmountXlm: '3.5',
  ...gone('A withdrawn essay'),
})
const unpublishedPassage = v2({
  _id: 'received-passage-unpublished',
  tipperId: 'lin',
  authorId: USER,
  tipperName: 'Lin Reader',
  authorName: 'QA Reader',
  tipper,
  status: 'SETTLED',
  channel: 'tab',
  createdAt: at(0.75),
  amountCents: 10,
  grossBaseUnits: '10000000',
  highlightText: 'A line from a withdrawn essay.',
  highlightId: 'highlight-3',
  ...gone('A withdrawn essay'),
})
const unpublishedSent = v2({
  _id: 'sent-unpublished',
  tipperId: USER,
  authorId: 'grace',
  authorName: 'Grace Hopper',
  tipperName: 'QA Reader',
  status: 'CONFIRMED',
  channel: 'direct',
  createdAt: at(1.5),
  amountCents: 15,
  stellarAmountXlm: '1.5',
  ...gone('A removed piece'),
})
/** The received articles read at its limit (`LIST_LIMIT`, 100). */
const atLimit: Row[] = Array.from({ length: 100 }, (_, i) =>
  v2({
    _id: `received-limit-${i + 1}`,
    tipperId: 'lin',
    authorId: USER,
    tipperName: 'Lin Reader',
    authorName: 'QA Reader',
    tipper,
    status: 'CONFIRMED',
    channel: 'direct',
    createdAt: at(6 + i),
    amountCents: 5,
    ...source(`Essay ${i + 1}`, `essay-${i + 1}`, 'qa'),
  })
)

type Sources = Record<keyof TipActivitySources, Row[]>
const NONE: Sources = {
  sentArticles: [],
  receivedArticles: [],
  sentPassages: [],
  receivedPassages: [],
}
const FULL: Sources = {
  sentArticles: sent,
  receivedArticles: received,
  sentPassages,
  receivedPassages,
}
const DATA: Sources =
  state === 'empty'
    ? NONE
    : state === 'unpublished'
      ? {
          sentArticles: [unpublishedSent, ...sent],
          receivedArticles: [unpublishedReceived, ...received],
          sentPassages,
          receivedPassages: [unpublishedPassage, ...receivedPassages],
        }
      : state === 'limit'
        ? { ...FULL, receivedArticles: atLimit }
        : FULL
/** The other account's history: one tip it sent, none from the first. */
const OTHER_DATA: Sources = {
  ...NONE,
  sentArticles: [
    v2({
      _id: 'other-sent',
      tipperId: OTHER,
      authorId: 'grace',
      authorName: 'Grace Hopper',
      tipperName: 'QA Other',
      status: 'CONFIRMED',
      channel: 'direct',
      createdAt: at(1),
      amountCents: 15,
      stellarAmountXlm: '1.5',
      ...source('A second account’s pick', 'second-pick', 'grace'),
    }),
  ],
}
const READS: Record<string, keyof TipActivitySources> = {
  'tips.getUserSentTips': 'sentArticles',
  'tips.getUserReceivedTips': 'receivedArticles',
  'highlightTips.getByTipper': 'sentPassages',
  'highlightTips.getByAuthor': 'receivedPassages',
}

/** What the page can change; every change re-renders the reads. */
const store = {
  version: 0,
  user: USER,
  /** The slow read: pending, answered or failed. */
  slow: (state === 'slow' ? 'pending' : 'answered') as
    | 'pending'
    | 'answered'
    | 'failed',
  /** Reads that still return the previous account's rows once. */
  stale: new Set<string>(),
  subscriptions: {} as Record<
    string,
    { subscribed: number; unsubscribed: number }
  >,
}
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const changed = () => {
  store.version += 1
  listeners.forEach((listener) => listener())
}
;(window as unknown as { __history: unknown }).__history = {
  answer: () => {
    store.slow = 'answered'
    changed()
  },
  fail: () => {
    store.slow = 'failed'
    changed()
  },
  pend: () => {
    store.slow = 'pending'
    changed()
  },
  switchAccount: () => {
    store.user = OTHER
    store.stale = new Set([...Object.keys(READS), 'tabs.getMyTab'])
    changed()
  },
  subscriptions: store.subscriptions,
}

const dataOf = (user: string) => (user === USER ? DATA : OTHER_DATA)

export function useQuery(ref: unknown, args?: unknown) {
  const name = String(ref)
  useSyncExternalStore(subscribe, () => store.version)
  const skip = args === 'skip'
  // A subscription per mount, as Convex counts them.
  useEffect(() => {
    if (skip) return
    const count = (store.subscriptions[name] ??= {
      subscribed: 0,
      unsubscribed: 0,
    })
    count.subscribed += 1
    if (
      answerOnRetry &&
      name === 'tips.getUserReceivedTips' &&
      count.subscribed > 1 &&
      store.slow === 'pending'
    ) {
      store.slow = 'answered'
      queueMicrotask(changed)
    }
    return () => {
      count.unsubscribed += 1
    }
  }, [name, skip])
  if (skip) return undefined
  // The previous account's cached rows, for one render after a switch.
  const stale = store.stale.delete(name)
  if (stale) queueMicrotask(changed)
  const user = stale ? USER : store.user
  // The reader has no tab, so the history does not wait for one.
  if (name === 'tabs.getMyTab') return tabStalled ? undefined : null
  const read = READS[name]
  if (!read) throw new Error(`The history fixture has no read ${name}.`)
  if (state === 'loading') return undefined
  // convex/react throws a failed query's error during render.
  if (state === 'error' && read === 'receivedArticles')
    throw new Error('[CONVEX Q(tips:getUserReceivedTips)] Server Error')
  if (read === 'receivedArticles' && store.slow === 'pending') return undefined
  if (read === 'receivedArticles' && store.slow === 'failed')
    throw new Error('[CONVEX Q(tips:getUserReceivedTips)] Server Error')
  return dataOf(user)[read]
}

export function useAuth() {
  const user = useSyncExternalStore(subscribe, () => store.user)
  return {
    user:
      user === USER
        ? { _id: USER, username: 'qa', name: 'QA Reader' }
        : { _id: OTHER, username: 'qa-other', name: 'QA Other' },
    isAuthenticated: true,
    isLoading: false,
  }
}
