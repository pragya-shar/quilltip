import {
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react'
import { PrivateView } from '../../../lib/auth/privateView'
import type {
  TippedWordsView,
  WordsEntry,
  WordsPlaceView,
} from '../../../lib/pocket/tippedWords'

// The writer's tips with the words they were given for, as the server lists
// them (convex/activity.ts, `tippedWords` and `wordsNow`), for the sheet
// "Words readers tipped". No backend.
//   ?tipped=  many (default: every state, three articles), one, none,
//             dropped (none of the newest page can be listed), unknown (many,
//             and two tips for words that are not known), loading
//   ?tipped-page=  the page size (default 25)
//   ?tipped-place=twice  the older of two lines with the same words was
//             tipped before an edit
//   ?tipped-read=held  as the live reads: while the sign-in is checked they
//             have no answer. After that the list has none until
//             `answerWords()`, and each place is asked for again
// `arriveWords()`: a tip arrives on the line that was tipped first.
// `thanksHeld`, `wordsAsked`: what was read, by receipt id.

const MINUTE = 60_000
const params = new URLSearchParams(location.search)
const kind = params.get('tipped') ?? 'many'
const PAGE = Number(params.get('tipped-page') ?? 25)
export const readsAnew = params.get('tipped-read') === 'held'
let answered = true

const FERRY = { id: 'article-ferry', title: 'What the ferry cost' }
const LEDGER = { id: 'article-ledger', title: 'The ledger my grandmother kept' }
const LETTERS = {
  id: 'article-letters',
  title: 'رسائل من الميناء, and other letters 📮',
}

type Tip = {
  id: string
  /** Minutes ago. */
  ago: number
  article: { id: string; title: string }
  words: string | null
  /** Without words: the whole article, unless this says otherwise. */
  on?: 'unknown'
  line?: string
  start?: number
  cents: number
  state?: 'accepted' | 'on-chain'
  /** The part of a short tip that was paid, 0 to 1. */
  short?: number
  out?: boolean | null
}

const QUEUE =
  'By the third winter we had stopped asking what a crossing cost, because the answer was never the fare. It was the hour in the queue with the engine off, the thermos passed from car to car, and the men who knew every name on the island and called none of them. My father paid in coins he had counted at the kitchen table, and he counted them again at the window.'

const TIPS: Tip[] = [
  {
    id: 'words-1',
    ago: 2,
    article: FERRY,
    words: 'Nobody waved. That was the fare.',
    line: 'fare',
    start: 420,
    cents: 10,
    state: 'accepted',
  },
  {
    id: 'words-2',
    ago: 38,
    article: FERRY,
    words: QUEUE,
    line: 'queue',
    start: 60,
    cents: 100,
  },
  {
    id: 'words-3',
    ago: 51,
    article: FERRY,
    words: 'Nobody waved. That was the fare.',
    line: 'fare',
    start: 420,
    cents: 25,
  },
  {
    id: 'words-4',
    ago: 60 * 5,
    article: LEDGER,
    words: 'She wrote the debts in pencil and the kindnesses in ink.',
    line: 'ink',
    start: 12,
    cents: 50,
    short: 0,
  },
  {
    id: 'words-5',
    ago: 60 * 20,
    article: FERRY,
    words: 'Nobody waved. That was the fare.',
    line: 'fare',
    start: 420,
    cents: 10,
    out: true,
  },
  {
    id: 'words-6',
    ago: 60 * 26,
    article: FERRY,
    words: 'Nobody waved. That was the fare.',
    line: 'fare-again',
    start: 1310,
    cents: 5,
    out: null,
  },
  {
    id: 'words-7',
    ago: 60 * 49,
    article: LETTERS,
    words: 'كتبت لك من الميناء، حيث ينام البحر.',
    line: 'sea',
    start: 0,
    cents: 200,
    out: true,
  },
  {
    id: 'words-8',
    ago: 60 * 50,
    article: LEDGER,
    words: null,
    cents: 100,
    short: 0.4,
  },
  {
    id: 'words-9',
    ago: 60 * 75,
    article: FERRY,
    words: null,
    cents: 1,
    out: true,
  },
]

const UNKNOWN: Tip[] = [
  {
    id: 'words-10',
    ago: 60 * 80,
    article: FERRY,
    words: null,
    on: 'unknown',
    cents: 20,
  },
  {
    id: 'words-11',
    ago: 60 * 90,
    article: FERRY,
    words: null,
    on: 'unknown',
    cents: 40,
  },
]

/** What `wordsNow` answers for the newest tip of each line. */
const PLACES: Record<string, WordsPlaceView> = {
  'words-1': {
    at: 'here',
    href: '/article#w-1abc-420-452',
    after: '…and the ramp came down on the stones.',
  },
  'words-2': { at: 'changed', href: '/article' },
  'words-4': { at: 'gone', href: '/elsewhere' },
  'words-6':
    params.get('tipped-place') === 'twice'
      ? { at: 'twice', href: '/article' }
      : {
          at: 'here',
          href: '/article#w-1abc-1310-1342',
          after: '…the night they brought my father home.',
        },
  'words-7': { at: 'here', href: '/article#w-1abc-0-36', after: null },
  'words-8': { at: 'whole', href: '/elsewhere' },
  'words-9': { at: 'unpublished' },
  'words-10': { at: 'unknown', href: '/elsewhere' },
}

const now = Date.now()
/** The running figures' grid, 1/10,000 of a cent. */
const roundCents = (cents: number) => Math.round(cents * 10_000) / 10_000
/** 0.4 XLM for ten cents. */
const units = (cents: number) => Math.round(cents * 400_000)

function entryOf(tip: Tip): WordsEntry {
  const short = tip.short !== undefined
  const share = short ? tip.short! : tip.state === 'accepted' ? 0 : 1
  const net = roundCents(tip.cents * 0.975)
  const paid = roundCents(tip.cents * share)
  const paidNet = roundCents(net * share)
  const long = tip.words !== null && tip.words.length > 160
  return {
    id: tip.id as WordsEntry['id'],
    requestId: null,
    role: 'writer',
    counterparty: { name: 'A reader', username: null },
    article: {
      id: tip.article.id as WordsEntry['article']['id'],
      title: tip.article.title,
      slug: '',
      authorUsername: null,
    },
    passage: long ? `${tip.words!.slice(0, 159)}…` : tip.words,
    ...(long ? { passageWhole: tip.words! } : {}),
    amountCents: tip.cents,
    netCents: net,
    paidCents: paid,
    paidNetCents: paidNet,
    feeCents: roundCents(tip.cents - net),
    unpaidCents: roundCents(tip.cents - paid),
    unpaidNetCents: roundCents(net - paidNet),
    state: short ? 'not-paid' : (tip.state ?? 'on-chain'),
    notPaidReason: short ? 'shortfall' : null,
    at: now - tip.ago * MINUTE,
    txHash: null,
    baseUnits: {
      token: 'XLM',
      gross: String(units(tip.cents)),
      net: String(units(net)),
    },
    on: tip.on ?? (tip.words === null ? 'article' : 'words'),
    line: tip.words === null ? null : tip.line!,
    start: tip.words === null ? null : tip.start!,
    paidNetUnits: String(units(paidNet)),
    out: tip.out === undefined ? false : tip.out,
  }
}

let entries: WordsEntry[] = (
  kind === 'none' || kind === 'dropped'
    ? []
    : kind === 'one'
      ? TIPS.slice(0, 1)
      : kind === 'unknown'
        ? [...TIPS, ...UNKNOWN]
        : TIPS
).map(entryOf)
const older = kind === 'dropped' ? TIPS.map(entryOf) : []
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The receipts a "Say thanks" can be sent for. */
export const wordsReceipts = [...TIPS, ...UNKNOWN]
  .map(entryOf)
  .map((entry) => ({
    id: entry.id,
    role: 'writer' as const,
    writerName: null,
    counted: entry.state !== 'not-paid' || entry.paidCents > 0,
  }))

const wordsAsked: string[] = []
const readAnswered = (yes: boolean) => {
  answered = yes
  listeners.forEach((listener) => listener())
}
Object.assign(window, {
  wordsAsked,
  answerWords: () => readAnswered(true),
  arriveWords: () => {
    entries = [
      entryOf({ ...TIPS[6]!, id: 'words-0', ago: 0, state: 'accepted' }),
      ...entries,
    ]
    listeners.forEach((listener) => listener())
  },
})

/** Whether the sign-in is being checked, for a read that then starts anew. */
const useChecked = () => {
  const here = useContext(PrivateView) === 'current'
  return readsAnew && !here
}

export function useTippedWords(articleId: string | null): TippedWordsView {
  const all = useSyncExternalStore(subscribe, () => entries)
  const hasAnswer = useSyncExternalStore(subscribe, () => answered)
  const checked = useChecked()
  const [pages, setPages] = useState(1)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!loading) return
    const id = window.setTimeout(() => {
      setPages((n) => n + 1)
      setLoading(false)
    }, 400)
    return () => window.clearTimeout(id)
  }, [loading])
  useLayoutEffect(() => {
    if (checked) readAnswered(false)
  }, [checked])
  if (checked || !hasAnswer)
    return {
      status: 'loading',
      entries: [],
      canLoadMore: false,
      loadingMore: false,
      loadMore: () => {},
    }
  const listed = (pages > 1 ? [...all, ...older] : all).filter(
    (entry) => !articleId || entry.article.id === articleId
  )
  const more =
    listed.length > pages * PAGE || (kind === 'dropped' && pages === 1)
  return {
    status: kind === 'loading' ? 'loading' : 'ready',
    entries: listed.slice(0, pages * PAGE),
    canLoadMore: more && !loading,
    loadingMore: loading,
    loadMore: () => setLoading(true),
  }
}

export function useWordsPlace(receiptId: string): WordsPlaceView {
  const checked = useChecked()
  const [place, setPlace] = useState<WordsPlaceView>(undefined)
  if (checked && place !== undefined) setPlace(undefined)
  useEffect(() => {
    if (checked) return
    wordsAsked.push(receiptId)
    const id = window.setTimeout(
      () => setPlace(PLACES[receiptId] ?? { at: 'gone', href: '/article' }),
      150
    )
    return () => window.clearTimeout(id)
  }, [receiptId, checked])
  return place
}
