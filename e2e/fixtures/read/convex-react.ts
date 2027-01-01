// convex/react for the read suite: no backend. The live article answers as
// `?doc=` says (current by default, changed, tipped, gone, or throw: the read
// fails); mutations are
// recorded by the fixture server, so the spec can see what was saved.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ConvexError } from 'convex/values'
import {
  getFunctionName,
  type FunctionReference,
  type FunctionReturnType,
} from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import { paymentsStore } from '../../../lib/payments/store'
import { canonicalText } from '../../../lib/passages/sentences'
import { textVersion, wordsAnchor } from '../../../lib/passages/textVersion'
import type {
  WordsEntry,
  WordsPlaceView,
} from '../../../lib/pocket/tippedWords'
import { ARTICLE, CONTENT, LINES, LONG_CONTENT, WORDS_CONTENT } from './article'
import { receiptText } from './walletTipServer'
import { PAUSED_BODY } from '../../../scripts/perf/paused-deployment-fixture'

const params = new URLSearchParams(location.search)
const run = params.get('run') ?? 'default'
const live = params.get('doc') ?? 'current'

// `backend=paused`: the backend is paused (#663). Every live read below that
// knows the pause throws what a paused deployment sends a subscription,
// until the spec calls `backend.resume()`; a read drawn after that answers.
// As with the live client, a read drawn anew has no answer at first
// (undefined) and answers or throws LATE_MS later. `backend.asks(name)`
// counts those answers per function. `backend.pause()` pauses it again: the
// reads on the page hear of it at once, as a live subscription does.
const pausing = params.get('backend') === 'paused'
const LATE_MS = 300
const backend = { paused: pausing, asks: new Map<string, number>() }
const reads = new Set<() => void>()
Object.assign(window, {
  backend: {
    resume: () => {
      backend.paused = false
    },
    pause: () => {
      backend.paused = true
      for (const draw of [...reads]) draw()
    },
    asks: (name: string) => backend.asks.get(name) ?? 0,
  },
})
const refusedWhilePaused = (name: string) => {
  if (backend.paused)
    throw new Error(`[CONVEX Q(${name})] ${PAUSED_BODY.errorMessage}`)
}
/** With `backend=paused`: false until the read, drawn anew, has waited
 * LATE_MS for its answer. Always true otherwise. */
function useAnswered(name: string) {
  const [answered, setAnswered] = useState(!pausing)
  const [, draw] = useState(0)
  useEffect(() => {
    const again = () => draw((n) => n + 1)
    reads.add(again)
    return () => void reads.delete(again)
  }, [])
  useEffect(() => {
    if (answered) return
    const timer = setTimeout(() => {
      backend.asks.set(name, (backend.asks.get(name) ?? 0) + 1)
      setAnswered(true)
    }, LATE_MS)
    return () => clearTimeout(timer)
  }, [answered, name])
  return answered
}

// `kept=1`: the reader kept the quote's last sentence. `kept=stale`: the
// row's offsets fall on that sentence, but its text is from an older version.
const kept = params.get('kept')
const STALE_TEXT = 'It seldom remembers anyone.'

/** The reader's kept line in the fixture: the quote's last sentence. */
export const KEPT_LINE = {
  _id: 'hk1',
  userId: 'u1',
  text: 'It rarely remembers anyone.',
}

// `recent=pending`: a $1 tip of this reader's to the article has no outcome
// yet (made on another device, or before a reload). `recent=refreshable`:
// its sequence was taken and the original can still refresh. `recent=paid`: a
// settled tip on the quote's last sentence. `recent=own`: none at first;
// a press of the payments fixture's `pay=pending-own` lists its own request
// as pending (`recent.add`), as the server's prepared row does.
// `recent.end(state)` gives the tips that state from now on ('accepted',
// 'settled', 'failed'), as the live read answers anew when a row changes.
// `recent.switchAccount()`: another reader signs in in this tab: a new
// session pair, a new current user, and their own tips (none).
const recent = params.get('recent')
const earlier = {
  requestId: 'earlier',
  articleId: ARTICLE._id,
  amountCents: 100,
  passage: null,
}
let recentTips: { userId: string; outcomes: unknown[]; more: boolean } | null =
  null
let recentAnswers = 0
const recentListeners = new Set<() => void>()
const subscribeRecent = (listener: () => void) => {
  recentListeners.add(listener)
  return () => {
    recentListeners.delete(listener)
  }
}
const answerRecent = () => {
  recentAnswers += 1
  recentListeners.forEach((listener) => listener())
}
Object.assign(window, {
  recent: {
    add: (outcome: unknown) => {
      recentTips = {
        ...(recentTips ?? { userId: meNow._id, outcomes: [], more: false }),
        outcomes: [...(recentTips?.outcomes ?? []), outcome],
      }
      answerRecent()
    },
    switchAccount: () => {
      meNow = { ...ME, _id: 'u2', username: 'another-reader' }
      recentTips = { userId: meNow._id, outcomes: [], more: false }
      session = `${meNow._id}|fixture-session`
      settleStore()
      authListeners.forEach((listener) => listener())
      answerRecent()
    },
    // One article update after a refresh and submit on the other device.
    acceptReplacement: () => {
      if (!recentTips || (recent !== 'pending' && recent !== 'refreshable'))
        throw new Error('[fixture] no earlier tip')
      recentTips = {
        ...recentTips,
        outcomes: [
          { ...earlier, requestId: 'fresh', state: 'accepted' },
          { ...earlier, state: 'failed', replacedByRequestId: 'fresh' },
        ],
      }
      answerRecent()
    },
    end: (state: string) => {
      if (!recentTips) throw new Error('[fixture] no recent tips yet')
      recentTips = {
        ...recentTips,
        outcomes: recentTips.outcomes.map((outcome) => ({
          ...(outcome as object),
          state,
        })),
      }
      answerRecent()
    },
  },
})

// Answers are stable objects, as the live client's are between updates.
const LIVE_ARTICLE =
  live === 'gone'
    ? null
    : live === 'changed'
      ? { ...ARTICLE, contentVersion: 2 }
      : // A tip by another reader moves updatedAt, not the text.
        live === 'tipped'
        ? { ...ARTICLE, updatedAt: ARTICLE.updatedAt + 1 }
        : ARTICLE
// `acct=passkey`: a passkey account, which no wallet can fund; else a
// wallet account. `acct=slow`: the profile has not answered yet;
// `kind=late`: not until `answerKind()`.
const acct = params.get('acct')
const kindLate = params.get('kind') === 'late'
let kindAnswered = !kindLate
Object.assign(window, {
  answerKind: () => {
    kindAnswered = true
    answerRecent()
  },
})
const ME = {
  _id: acct === 'writer' ? ARTICLE.author.id : 'u1',
  username: acct === 'writer' ? ARTICLE.author.username : 'reader',
  passkeyAccount: acct === 'passkey',
}
/** The signed-in user now: another after `recent.switchAccount()`. */
let meNow = ME
const NO_ROWS: unknown[] = []
let keptRows: unknown[] | undefined

// `words=`: the writer's own tips on this article by their words
// (`activity.tippedWords`), with `acct=writer`: two by default, `none`,
// `failed` (the newest did not complete, an older one did), `loading`, or
// `unavailable` (the read fails).
const words = params.get('words')
const WORDS_TEXT = canonicalText(
  { words: WORDS_CONTENT, long: LONG_CONTENT }[params.get('body') ?? ''] ??
    CONTENT
).text
const tippedEntry = (
  id: string,
  passage: string | null,
  cents: number,
  state: 'accepted' | 'on-chain'
): WordsEntry => {
  const net = Math.round(cents * 9_750) / 10_000
  const paid = state === 'on-chain' ? cents : 0
  const paidNet = state === 'on-chain' ? net : 0
  return {
    id: id as WordsEntry['id'],
    requestId: null,
    role: 'writer',
    counterparty: { name: 'A reader', username: null },
    article: {
      id: ARTICLE._id as WordsEntry['article']['id'],
      title: ARTICLE.title,
      slug: ARTICLE.slug,
      authorUsername: null,
    },
    passage,
    amountCents: cents,
    netCents: net,
    paidCents: paid,
    paidNetCents: paidNet,
    feeCents: Math.round((cents - net) * 10_000) / 10_000,
    unpaidCents: cents - paid,
    unpaidNetCents: Math.round((net - paidNet) * 10_000) / 10_000,
    state,
    notPaidReason: null,
    at: Date.now() - 60_000,
    txHash: null,
    baseUnits: {
      token: 'XLM',
      gross: String(Math.round(cents * 400_000)),
      net: String(Math.round(net * 400_000)),
    },
    on: passage === null ? 'article' : 'words',
    line: passage && `line-${id}`,
    start: passage ? WORDS_TEXT.indexOf(passage) : null,
    out: false,
    paidNetUnits: String(Math.round(paidNet * 400_000)),
  }
}
const TIPPED: WordsEntry[] = [
  tippedEntry('words-late', LINES.late, 10, 'accepted'),
  tippedEntry('words-green', LINES.green, 100, 'on-chain'),
]
/** How many of the writer's tips were asked for, on each opening. */
const wordsAsked: number[] = []
Object.assign(window, { wordsAsked })
const wordsNowOf = (receiptId: string): WordsPlaceView => {
  const entry = TIPPED.find(({ id }) => id === receiptId)
  if (!entry?.passage) return null
  const startOffset = WORDS_TEXT.indexOf(entry.passage)
  return {
    at: 'here',
    href: `/${ARTICLE.author.username}/${ARTICLE.slug}#${wordsAnchor({
      version: textVersion(WORDS_TEXT),
      startOffset,
      endOffset: startOffset + entry.passage.length,
    })}`,
    after: null,
  }
}

// `heat=`: the writer's passages by what was paid for them
// (`highlightTips.getOwnArticlePassageStats`), with `acct=writer`: two by
// default, `partial` (more tips than one read counts), `rolling` (the month's
// are gone with the next hour), `loading`, or `unavailable` (the read fails).
const heat = params.get('heat')
const heatHour = Math.floor(Date.now() / 3_600_000)
const firstPassage = {
  highlightId: 'reader-passage',
  text: 'green cloth',
  startOffset: 59,
  endOffset: 70,
  tipCount: 2,
  totalAmountCents: 250,
}
const secondPassage = {
  highlightId: 'other-passage',
  text: 'A peso for the bus.',
  startOffset: 202,
  endOffset: 222,
  tipCount: 1,
  totalAmountCents: 75,
}
const emptyHeat = {
  complete: true,
  totalTips: 0,
  uniqueTippers: 0,
  totalAmountCents: 0,
  topHighlights: [],
}
const monthHeat = {
  complete: true,
  totalTips: 2,
  uniqueTippers: 1,
  totalAmountCents: 250,
  topHighlights: [firstPassage],
}
const allHeat = {
  complete: heat !== 'partial',
  totalTips: heat === 'partial' ? 2_000 : 3,
  uniqueTippers: heat === 'partial' ? 1_681 : 2,
  totalAmountCents: heat === 'partial' ? 138_325 : 325,
  topHighlights: [
    heat === 'partial'
      ? {
          ...firstPassage,
          text: 'She never added the columns. When I asked her why, she said the totals were not the point, and went back to writing in her small upright hand. Five to Señora Ruiz, for the medicine. One to a singer on the 14 bus. Ten to the school, for the roof that leaked onto the third row of desks.',
          tipCount: 1_124,
          totalAmountCents: 80_000,
        }
      : firstPassage,
    secondPassage,
  ],
}
/** The time ranges asked for since the page loaded, each once. */
const ranksAsked: string[] = []
Object.assign(window, { ranksAsked })

// `follow=`: what the reader's follow of the writer answers. `on`: already
// following. `own`: the reader is the writer. `unread`: the read fails.
// `silent`: the read never answers. `refused`: every change fails, with no
// code. A code of `follows.set`: a change is refused with it. `slow`: a
// change waits for `follow.answer()`. `follow.failRead()`: the read fails
// from now on; `follow.signOut()`: the reader signed out elsewhere.
type FollowSet = FunctionReturnType<typeof api.follows.set>
type FollowState = FunctionReturnType<typeof api.follows.state>
const follow = params.get('follow')
const FOLLOWING: FollowState = { following: true }
const NOT_FOLLOWING: FollowState = { following: false }
let followed = follow === 'on' ? FOLLOWING : NOT_FOLLOWING
let unread = follow === 'unread'
const followListeners = new Set<() => void>()
const tellFollow = () => followListeners.forEach((listener) => listener())
const subscribeFollow = (listener: () => void) => {
  followListeners.add(listener)
  return () => {
    followListeners.delete(listener)
  }
}
const heldFollows: Array<() => void> = []
Object.assign(window, {
  follow: {
    answer: () => heldFollows.shift()?.(),
    failRead: () => {
      unread = true
      tellFollow()
    },
    signOut: () => {
      session = null
      settleStore()
      authListeners.forEach((listener) => listener())
    },
  },
})
/** Refused whether the reader starts to follow or stops; the others are
 * refusals of a start (convex/follows.ts). */
const REFUSED_BOTH_WAYS = ['NOT_SIGNED_IN', 'FOLLOW_SELF']
/** What `follows.set` does: its answer, or a coded refusal. As the live
 * client orders it, the mutation resolves and then the read changes, in one
 * task. */
async function setFollow(on: boolean): Promise<FollowSet> {
  if (follow === 'slow')
    await new Promise<void>((resolve) => heldFollows.push(resolve))
  if (follow === 'refused') throw new Error('[CONVEX] Server Error')
  if (
    follow &&
    /^[A-Z_]+$/.test(follow) &&
    (on || REFUSED_BOTH_WAYS.includes(follow))
  )
    throw new ConvexError({ code: follow, message: `[fixture] ${follow}` })
  return new Promise((resolve) => {
    const answer = on ? FOLLOWING : NOT_FOLLOWING
    resolve(answer)
    followed = answer
    tellFollow()
  })
}

type QueryAnswer =
  | { status: 'pending' }
  | { status: 'success'; data: unknown }
  | { status: 'error'; error: Error }

/**
 * As lib/convex/useQueryState reads it: the receipt's Follow. Sheets this
 * page declares and never opens here (Write's Publish) ask through it too:
 * never answered. The account is asked for here as well, and answers when
 * `useQuery` answers it: `acct=slow` and `kind=late` hold it back.
 */
export function useQuery_experimental({
  query,
  args,
}: {
  query: FunctionReference<'query'>
  args: unknown
  throwOnError?: boolean
}): QueryAnswer {
  const state = useSyncExternalStore(
    subscribeFollow,
    () => followed,
    () => followed
  )
  const failed = useSyncExternalStore(
    subscribeFollow,
    () => unread,
    () => unread
  )
  const read = useAnswer(query, args)
  if (args === 'skip') return { status: 'pending' }
  switch (getFunctionName(query)) {
    case 'follows:state':
      if (follow === 'silent') return { status: 'pending' }
      if (failed)
        return { status: 'error', error: new Error('[fixture] follows:state') }
      return { status: 'success', data: state }
    default:
      return read
  }
}

/** Any other read, as `useQuery` below answers it: a read that throws there
 * is an error here, as the live client hands it back. */
function useAnswer(query: FunctionReference<'query'>, args: unknown) {
  try {
    const data: unknown = useQuery(query, args)
    return data === undefined
      ? ({ status: 'pending' } as const)
      : ({ status: 'success', data } as const)
  } catch (error) {
    return { status: 'error', error: error as Error } as const
  }
}

/** The balance's thanks for tips read this way: none is answered here. */
const NO_ANSWERS: Record<string, undefined> = {}
export const useQueries = () => NO_ANSWERS

/** A paged read: the writer's tips by their words, for the list opened from
 * under the article. Any other (the writer's own lines on their page) has
 * none here. Never more. */
export const usePaginatedQuery = (
  ref: FunctionReference<'query'>,
  args: unknown,
  { initialNumItems }: { initialNumItems: number }
) => {
  const tips =
    args !== 'skip' && getFunctionName(ref) === 'activity:tippedWords'
  useEffect(() => {
    if (tips) wordsAsked.push(initialNumItems)
  }, [tips, initialNumItems])
  return {
    results: tips ? TIPPED : NO_ROWS,
    status: 'Exhausted' as const,
    isLoading: false,
    loadMore: () => {},
  }
}

const everySoOften = (listener: () => void) => {
  const timer = setInterval(listener, 100)
  return () => clearInterval(timer)
}
const never = () => () => {}

export function useQuery(ref: FunctionReference<'query'>, args?: unknown) {
  // This browser's open wallet tip, as the server has it now.
  const wallet =
    args !== 'skip' && getFunctionName(ref) === 'walletTips:receipt'
      ? (args as { submissionId: string }).submissionId
      : null
  const receipt = useSyncExternalStore(
    wallet ? everySoOften : never,
    () => (wallet ? receiptText(wallet) : ''),
    () => ''
  )
  const answer = useMemo(
    () => (receipt ? JSON.parse(receipt) : null),
    [receipt]
  )
  const answered = useAnswered(getFunctionName(ref))
  // A change of the reader's recent tips draws the reads again.
  useSyncExternalStore(
    recent || kindLate ? subscribeRecent : never,
    () => recentAnswers,
    () => 0
  )
  if (wallet) return answer
  if (args === 'skip') return undefined
  switch (getFunctionName(ref)) {
    // The live check reads the article's id and text version only.
    // `doc=throw`: the read fails, as a query the server cannot run does.
    case 'articles:getArticleVersion':
      if (!answered) return undefined
      refusedWhilePaused('articles:getArticleVersion')
      if (live === 'throw')
        throw new Error('[fixture] getArticleVersion: Server Error')
      return LIVE_ARTICLE
        ? {
            _id: LIVE_ARTICLE._id,
            contentVersion: LIVE_ARTICLE.contentVersion ?? 0,
          }
        : null
    case 'users:getCurrentUser':
      return acct === 'slow' || !kindAnswered ? undefined : meNow
    // The writer page's own-page read (`route=unguarded`, page.tsx): no
    // boundary of its own, so a pause reaches the app's error screen.
    case 'writerPage:isOwn':
      if (!answered) return undefined
      refusedWhilePaused('writerPage:isOwn')
      return false
    // The newest one alone, for the way to the list under the article.
    case 'activity:tippedWords': {
      if (words === 'loading') return undefined
      if (words === 'unavailable') throw new Error('Tipped words unavailable')
      const none = !signedIn || acct !== 'writer' || words === 'none'
      const page = none || words === 'failed' ? [] : TIPPED.slice(0, 1)
      return { page, isDone: none, continueCursor: '' }
    }
    case 'activity:wordsNow':
      return wordsNowOf((args as { receiptId: string }).receiptId)
    case 'highlightTips:getOwnArticlePassageStats': {
      if (!signedIn || acct !== 'writer' || live === 'gone') return null
      const { window, asOfHour } = args as { window: string; asOfHour: number }
      if (!ranksAsked.includes(window)) ranksAsked.push(window)
      if (heat === 'loading') return undefined
      if (heat === 'unavailable') throw new Error('Passage tips unavailable')
      if (heat === 'rolling' && window !== 'all')
        return asOfHour <= heatHour ? monthHeat : emptyHeat
      if (window === '7d') return emptyHeat
      if (window === '30d') return monthHeat
      return allHeat
    }
    // The reader's own kept lines: the id, offsets and text only.
    case 'highlights:getMyKeptLines':
      if (kept === 'throw')
        throw new Error('[fixture] getMyKeptLines: Server Error')
      if (!kept) return NO_ROWS
      // Found in the rendered text once it is on the page.
      if (!keptRows && document.getElementById('read-body'))
        keptRows = [
          kept === 'stale' ? { ...keptRow(), text: STALE_TEXT } : keptRow(),
        ]
      return keptRows
    // The reader's own tips on this article, with their outcomes.
    case 'tabs:recentTipOutcomes': {
      if (!recent) return undefined
      if (!recentTips && document.getElementById('read-body')) {
        const { text, startOffset, endOffset } = keptRow()
        recentTips = {
          userId: ME._id,
          outcomes:
            recent === 'own'
              ? []
              : [
                  recent === 'refreshable'
                    ? {
                        ...earlier,
                        state: 'failed',
                        mayRefresh: true,
                        blocksForMs: 360_001,
                      }
                    : recent === 'paid'
                      ? {
                          ...earlier,
                          state: 'settled',
                          passage: { text, startOffset, endOffset },
                        }
                      : { ...earlier, state: 'pending' },
                ],
          more: false,
        }
      }
      return recentTips ?? undefined
    }
    default:
      return undefined
  }
}

/** The kept line's offsets, found in the rendered body's text. */
function keptRow() {
  const body = document.getElementById('read-body')
  const walker = body && document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  let seen = 0
  for (let node = walker?.nextNode(); node; node = walker!.nextNode()) {
    if (node.parentElement?.closest('figcaption, [data-read-skip]')) continue
    const at = node.textContent!.indexOf(KEPT_LINE.text)
    if (at >= 0)
      return {
        _id: KEPT_LINE._id,
        text: KEPT_LINE.text,
        startOffset: seen + at,
        endOffset: seen + at + KEPT_LINE.text.length,
      }
    seen += node.textContent!.length
  }
  return { ...KEPT_LINE, startOffset: 0, endOffset: 0, removedAt: 1 }
}

export function useMutation(ref: FunctionReference<'mutation'>) {
  const name = getFunctionName(ref)
  return async (args: unknown) => {
    const response = await fetch(`/api/mutations?run=${run}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, args }),
    })
    // A refusal carries its code, as the backend's own does.
    if (!response.ok)
      throw Object.assign(
        new Error('Fixture mutation failed'),
        await response.json().catch(() => null)
      )
    const answer = (await response.json()) as { id: string; code?: string }
    if (name === 'follows:set') return setFollow((args as { on: boolean }).on)
    // A share answers with its code; every other mutation with an id.
    return name === 'shares:create' ? { code: answer.code } : answer.id
  }
}

// Signed in, unless the payments scenario is a signed-out visitor; loading
// until `?auth=delay-<ms>` has passed, as the payments fixture's reading.
const signedIn = params.get('pay') !== 'signed-out'
let AUTH = { isLoading: false, isAuthenticated: signedIn }
// As the shell keeps it (components/payments/PaymentsShell): whose session
// this browser holds. The fixture has no deployment, so no session token:
// the store reads the reader's pair from here.
let session: string | null = signedIn
  ? `${follow === 'own' ? ARTICLE.author.id : ME._id}|fixture-session`
  : null
// With `new-key` the reader's sessions are ../newKey's.
const ownSession = !params.has('new-key')
if (ownSession)
  paymentsStore.readSession = () => paymentsStore.setSession(session)
const settleStore = () =>
  paymentsStore.set({ auth: session ? 'signed-in' : 'signed-out', session })
const LOADING = { isLoading: true, isAuthenticated: false }
const authDelay = Number(
  /^delay-(\d+)$/.exec(params.get('auth') ?? '')?.[1] ?? 0
)
let authAnswered = authDelay === 0
if (authAnswered && ownSession) settleStore()
const authListeners = new Set<() => void>()
if (!authAnswered)
  setTimeout(() => {
    authAnswered = true
    settleStore()
    authListeners.forEach((listener) => listener())
  }, authDelay)
const subscribeAuth = (listener: () => void) => {
  authListeners.add(listener)
  return () => {
    authListeners.delete(listener)
  }
}
/** A passkey account opened here (./cold.ts): the reader is signed in. */
export function signInFixture() {
  session = `${ME._id}|fixture-session`
  AUTH = { isLoading: false, isAuthenticated: true }
  document.documentElement.setAttribute('data-session', 'held')
  settleStore()
  authListeners.forEach((listener) => listener())
}
/** The session token's pair, known before the sign-in is confirmed. */
export const useFixtureSession = () =>
  useSyncExternalStore(subscribeAuth, () => session)
export const useConvexAuth = () =>
  useSyncExternalStore(
    subscribeAuth,
    () => (authAnswered ? AUTH : LOADING),
    () => LOADING
  )

/** The fixture's bound session pair (`<userId>|fixture-session`), or null
 * when signed out / still loading. Provided via `VisiblePair` in page.tsx.
 * With `new-key` it is ../newKey's, as the money store holds it: the page and
 * its figures name one session, as the app's do. */
export const useFixturePair = () =>
  useSyncExternalStore(
    ownSession ? subscribeAuth : paymentsStore.subscribe,
    () =>
      ownSession
        ? authAnswered
          ? session
          : null
        : paymentsStore.get().session,
    () => null
  )

/**
 * The reader's supporter number, as the server answers it (or does not):
 * `?supporter=<n>` that number (a whole one, 1 to 2,000), `none` no number, `error` a refusal, `throw`
 * a client that throws at once, `slow` no answer until the spec calls
 * `supporter.answer(n)`. `supporter.calls` is what was asked.
 */
const supporterMode = params.get('supporter')
type Mine = FunctionReturnType<typeof api.supporters.mine>
const mineOf = (number: number): Mine => {
  if (!Number.isInteger(number) || number < 1 || number > 2_000)
    throw new Error(`[fixture] no supporter has the number ${number}`)
  return { number }
}
const supporter = {
  calls: [] as Array<{ name: string; args: unknown }>,
  answer: (_number: number) => {},
}
Object.assign(window, { supporter })
const client = {
  query: (ref: FunctionReference<'query'>, args: unknown): Promise<Mine> => {
    supporter.calls.push({ name: getFunctionName(ref), args })
    if (supporterMode === 'throw')
      throw new Error('[fixture] the client is closed')
    if (supporterMode === 'error')
      return Promise.reject(new Error('[fixture] supporters.mine refused'))
    if (supporterMode === 'slow')
      return new Promise((resolve) => {
        supporter.answer = (number) => resolve(mineOf(number))
      })
    return Promise.resolve(
      supporterMode === 'none' ? null : mineOf(Number(supporterMode))
    )
  },
}

// A wallet's tip signed out ends in a receipt that can make an account with a
// passkey. That flow reads the address of the page's client as it loads
// (lib/passkey/authLoader.ts), so this page has a client, as every page has.
const address = { url: 'https://fixture.invalid' }
const savesAnAccount =
  params.has('wallet') && params.get('pay') === 'signed-out'

// No other live Convex client in the read suite, unless a spec asks for
// supporter numbers: the balance's live source reads this to tell whether
// one is wired (lib/pocket/liveSource.ts).
export const useConvex = () =>
  supporterMode ? client : savesAnAccount ? address : null
