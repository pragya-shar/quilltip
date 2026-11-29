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
 * - `loading`: the reads never answer, as with an unreachable backend.
 * - `error`: the received read fails.
 * Nothing is sent to a network.
 */
import type { TipActivitySources } from '../../../lib/account/tipActivity'

const USER = 'qa-user'
const params = new URLSearchParams(location.search)
const state = params.get('state') ?? 'full'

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

const DATA: Record<keyof TipActivitySources, Row[]> =
  state === 'empty'
    ? {
        sentArticles: [],
        receivedArticles: [],
        sentPassages: [],
        receivedPassages: [],
      }
    : {
        sentArticles: sent,
        receivedArticles: received,
        sentPassages,
        receivedPassages,
      }
const READS: Record<string, keyof TipActivitySources> = {
  'tips.getUserSentTips': 'sentArticles',
  'tips.getUserReceivedTips': 'receivedArticles',
  'highlightTips.getByTipper': 'sentPassages',
  'highlightTips.getByAuthor': 'receivedPassages',
}

export function useQuery(ref: unknown, args?: unknown) {
  const name = String(ref)
  if (args === 'skip') return undefined
  // The reader has no tab, so the history does not wait for one.
  if (name === 'tabs.getMyTab') return null
  const read = READS[name]
  if (!read) throw new Error(`The history fixture has no read ${name}.`)
  if (state === 'loading') return undefined
  // convex/react throws a failed query's error during render.
  if (state === 'error' && read === 'receivedArticles')
    throw new Error('[CONVEX Q(tips:getUserReceivedTips)] Server Error')
  return DATA[read]
}

export function useAuth() {
  return {
    user: { _id: USER, username: 'qa', name: 'QA Reader' },
    isAuthenticated: true,
    isLoading: false,
  }
}
