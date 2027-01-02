'use client'

/**
 * The payments engine: loaded with `import()` by the shell in the root
 * layout (`PaymentsShell`) once the visitor is signed in or shows tip
 * intent, and kept mounted across client navigation, so the balance, the
 * device key and tips in flight persist between pages and resume after a
 * reload. It writes every view into `paymentsStore`; the hooks read them.
 *
 * Wallet-free: it reads `balance.session` (keyed by the signed-in user), the
 * reader's first page of `activity.mine` and this browser's outbox; the
 * signer (session key, local ledger, Stellar SDK) loads with a second
 * `import()` when the browser is idle and the reader has a balance. The send
 * rules (single flight, an error ends one job only, jobs bound to one
 * reader, account changes mid-send) are in `lib/payments/send-queue.ts`.
 */
import { useVisibleAuth } from '@/lib/auth/privateView'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useLayoutEffect,
} from 'react'
import {
  useMutation,
  usePaginatedQuery,
  type ReactMutation,
} from 'convex/react'
import { api } from '@/convex/_generated/api'
import { stopClassOf } from '@/system/money/tipOutcome'
import type { Id } from '@/convex/_generated/dataModel'
import { useSteadyQuery, useSteadyState } from '@/lib/convex/useSteadyQuery'
import { useSeenMinute } from '@/lib/scheduling/useSeenMinute'
import { centsToBaseUnits } from '@/lib/payments/money'
import {
  NO_ANSWER_MS,
  OUTBOX_TTL_MS,
  entryFor,
  pressedOn,
  waitsForReader,
  pageOutbox,
  type OutboxEntry,
  type TipPress,
} from '@/lib/payments/outbox'
import { pageLoad } from '@/lib/payments/pageLoad'
import { createLeftovers, type Leftovers } from '@/lib/payments/leftovers'
import { saidSavedTips } from '@/lib/payments/saidSavedTips'
import { sentOnce } from '@/lib/payments/sentOnce'
import {
  earlierEnds,
  earlierOutcome,
  type EarlierOutcome,
} from '@/lib/payments/earlierEnds'
import { fromBalanceOutcome } from '@/lib/payments/fromBalance'
import { balanceStop } from '@/lib/payments/balanceStop'
import { crossTabLocksSupported } from '@/lib/browser/crossTabLock'
import { clocksAt } from '@/lib/payments/crossedPress'
import { paymentsStore, readerOf } from '@/lib/payments/store'
import {
  bindingHolds,
  pairOf,
  paymentsActions,
} from '@/lib/payments/storeActions'
import { bindSignOutStop } from '@/lib/payments/signOutStop'
import { targetKey } from '@/lib/payments/target'
import {
  clocksNow,
  firstPrepares,
  firstTipFor,
  freshForMs,
} from '@/lib/payments/firstTipRequest'
import { leftChoiceOf, leftTips } from '@/lib/payments/leftTips'
import {
  createPressRule,
  type Begun,
  type PressRule,
} from '@/lib/payments/pressRule'
import { letGoUnused, publishTip } from '@/lib/payments/publishTip'
import { reservedTips } from '@/lib/payments/reservedTips'
import type { ActivityView } from '@/lib/payments/types'
import { tipAmount } from '@/lib/payments/money'
import {
  earlierRefusal,
  forgetResults,
  noteResult,
  noteSent,
  noteWalletChange,
  sendingOf,
} from '@/lib/payments/pressAfterResult'
import {
  buildTokenContractId,
  notePrice,
  priceForBuildToken,
  priceMemoryEnds,
  pricePausedUntil,
  readPriceMemory,
} from '@/lib/payments/signBounds'
import {
  EXPIRED_CONFIRMED,
  PREPARE_KEY,
  SERVER_WINDOW_MS,
  conclude,
  follow,
  idsOf,
  idsToCheck,
  keysOf,
  nextAskIn,
  readBy,
  stillAsAsked,
  type RequestAnswer,
} from '@/lib/payments/reconcile'
import { readTipIds, sweepTipIds, writeTipIds } from '@/lib/payments/tipEnds'
import { tipNumber } from '@/lib/payments/tipNumber'
import { choiceKey, tipOffers } from '@/lib/payments/tipOffers'
import {
  awaitsJob,
  onJob,
  onOnline,
  tapOnce,
  type JobStatus,
} from '@/lib/payments/tip-machine'
import type {
  BalanceView,
  Cents,
  TipController,
  TipMeta,
  TipPhase,
  TipTarget,
  UnavailableReason,
} from '@/lib/payments/types'
import { estimateLedgerTime } from '@/lib/payments/format'
import type { DeviceReading, Signer } from '@/lib/payments/live/signer'
import { convexErrorCode } from '@/lib/tab-ui/tip-flow'
import {
  createSendQueue,
  type QueueBinding,
  type QueueContext,
  type SendQueue,
} from '@/lib/payments/send-queue'
import {
  TIP_LADDER,
  balanceViewOf,
  effectiveChoice,
  sendablePressedAmount,
  tipBlocked,
  pendingByArticle,
  readerItemsOf,
  pageState,
  publicChoices,
  unansweredEntries,
  type ActivityEntry,
  type DeviceState,
} from '@/lib/payments/views'
import { keySupport } from '@/components/newcomer/keySupport'
import { EarningsWatch } from './EarningsWatch'
import { useAsOf } from './useAsOf'
import { TipContextWatch } from './TipContextWatch'
import { WriterWatch } from './WriterWatch'

const READER_PAGE = 20
/** How long the neutral end waits for the reader's activity to load. */
export const ACTIVITY_WAIT_MS = 60_000

const NO_JOBS: Record<string, JobStatus> = {}
type PressTold = NonNullable<Parameters<typeof createPressRule>[0]['told']>
/** How often an unanswered tip of this page load is run again. */
const RESUME_EVERY_MS = 10_000
/** A device being checked is read again after this long. */
const READ_AGAIN_MS = 5_000
/** Request ids per question (`TIP_REQUEST_CHECK_MAX` on the server). */
const ASK_GROUP = 50
const CLOCK_MS = 30_000

/**
 * What outlives a remount of the engine for the same reader (the shell's
 * boundary loads it again after a payments query throws): the send queue
 * with the jobs it runs, their reports, and the controls' phases. So a
 * remount never runs a second job on a tip in flight, and a control that
 * says "Sending" still says it. Keyed by reader and pair; a new pair starts
 * empty. The queue reads the mounted engine through `live`.
 */
const kept: {
  queue: { key: string; queue: SendQueue } | null
  /** What this page does with a press of this pair (pressRule.ts). */
  rule: { pair: string; rule: PressRule } | null
  jobs: { key: string; jobs: Record<string, JobStatus> }
  tips: { pair: string | null; all: Record<string, unknown> }
  /**
   * Every tip this page has seen in the outbox, by the id it was pressed
   * with (its first id): the last entry seen, with any voucher it ever held.
   * A control whose tip left the outbox (another tab ended it) is decided
   * from this, under every id the tip had.
   */
  seen: {
    pair: string | null
    tips: Map<string, OutboxEntry>
    /** When a tip never seen here was first asked about: its age. */
    firstAsked: Map<string, number>
    /** When each tip's neutral end was first due, for the activity wait. */
    dueSince: Map<string, number>
  }
  /** The queue that sends now. It stops when another one takes its place, and
   * goes on through a second look at the session of the same reader. */
  sends: SendQueue | null
  live: {
    context: QueueContext
    /** The reader's balance takes no tips now: a withdrawal was asked for. */
    closed: boolean
    /** How often this page saw that begin. */
    closings: number
    /** The last balance answer says that the server compares tips. */
    comparesTips: boolean
    /** Says on its button that a tip on offer there was sent. */
    told: PressTold | null
    /** The jobs that wait to know who is here (`onAway`). */
    looks: Set<() => void>
    mutations: {
      prepareTip: ReactMutation<typeof api.tabs.prepareTip>
      releasePrepare: ReactMutation<typeof api.tabs.releasePrepare>
      submitTip: ReactMutation<typeof api.tabs.submitTip>
      seenSavedTip: ReactMutation<typeof api.savedTips.seen>
    } | null
    onJobs:
      | ((jobs: { key: string; jobs: Record<string, JobStatus> }) => void)
      | null
  }
  /** Tips that their reader sent from Balance, by the id they were pressed
   * with, until they end. */
  fromBalance: Map<string, OutboxEntry>
  /** The wallet that this reader's presses are for, null while none is linked.
   * And when this page last saw one go or another take its place
   * (`Date.now()`): a press from before then is not for this one. */
  wallet: { userId: string; address: string | null; since: number } | null
  /** First tips' prepares from their gift asks, each for one prepare. */
  firstPrepared: ReturnType<typeof firstPrepares>
} = {
  queue: null,
  rule: null,
  jobs: { key: '', jobs: {} },
  tips: { pair: null, all: {} },
  seen: {
    pair: null,
    tips: new Map(),
    firstAsked: new Map(),
    dueSince: new Map(),
  },
  sends: null,
  live: {
    context: { binding: null, signer: null, keyId: null },
    closed: false,
    closings: 0,
    comparesTips: false,
    told: null,
    looks: new Set(),
    mutations: null,
    onJobs: null,
  },
  fromBalance: new Map(),
  wallet: null,
  firstPrepared: firstPrepares(),
}

/** A pair's control phases: its own, else what a remount kept for it. */
function tipsFor(
  state: { pair: string | null; all: Record<string, unknown> },
  at: string | null
): Record<string, unknown> {
  return state.pair === at
    ? state.all
    : at !== null && kept.tips.pair === at
      ? kept.tips.all
      : NO_TIP_STATES
}

/** The queue of a press is still the one of the reader here: an engine that is
 * taken away and mounted again keeps it, another account or session does not. */
const isQueueNow = (queue: SendQueue) => kept.queue?.queue === queue

/** The rule for the presses of this pair, the same one through a remount. */
function ruleOf(pair: string): PressRule {
  if (kept.rule?.pair !== pair)
    kept.rule = {
      pair,
      rule: createPressRule({
        pair,
        // Asked at each call: the server can change between two.
        comparesTips: () => kept.live.comparesTips,
        told: (tip) => kept.live.told?.(tip) ?? false,
      }),
    }
  return kept.rule.rule
}

/** A press made now waits behind a tip of this page. */
const waitsBehind = () =>
  reservedTips().length > 0 || (kept.queue?.queue.busy() ?? false)

/** What outlives a remount, for tests that set up a page's earlier state. */
export function engineMemoryForTest(): typeof kept {
  return kept
}

/** Forgets what outlives a remount (tests start each case as a new page). */
export function forgetEngineMemory(): void {
  kept.queue?.queue.dispose()
  kept.queue = null
  kept.sends?.dispose()
  kept.sends = null
  kept.rule = null
  kept.live.comparesTips = false
  tipOffers.clear()
  tipNumber.keepOnly(null)
  kept.jobs = { key: '', jobs: {} }
  kept.tips = { pair: null, all: {} }
  kept.seen = {
    pair: null,
    tips: new Map(),
    firstAsked: new Map(),
    dueSince: new Map(),
  }
  kept.fromBalance.clear()
  kept.wallet = null
  kept.firstPrepared = firstPrepares()
  forgetResults()
}

/** What a control says of a tip that this browser has not heard back about. */
const checkingOf = (entry: OutboxEntry): TipPhase => ({
  phase: 'checking',
  requestId: entry.requestId,
  amount: tipAmount(entry.amountCents),
  ...(entry.leftover ? { earlier: true as const } : {}),
})

function subscribeOnline(listener: () => void) {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

function whenIdle(run: () => void): () => void {
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number
    cancelIdleCallback?: (id: number) => void
  }
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(run, { timeout: 1500 })
    return () => w.cancelIdleCallback?.(id)
  }
  const id = window.setTimeout(run, 200)
  return () => window.clearTimeout(id)
}

const NO_TIP_STATES: Record<string, never> = {}
/** Job reports that end a tip. */
const ENDED = new Set(['sent', 'found', 'failed', 'unconfirmed'])

function useStoreValue<T>(
  select: (s: ReturnType<typeof paymentsStore.get>) => T
) {
  return useSyncExternalStore(
    paymentsStore.subscribe,
    () => select(paymentsStore.get()),
    () => select(paymentsStore.get())
  )
}

export function PaymentsEngine() {
  const { isAuthenticated, isLoading } = useVisibleAuth()
  const read = useSteadyState(
    api.balance.session,
    isAuthenticated ? {} : 'skip'
  )
  if (read.error) throw read.error
  const rawSession = read.value
  // Asked at each call of a tip. An answer that names nobody says nothing of
  // the server, and no answer keeps what the last one said.
  if (rawSession?.userId)
    kept.live.comparesTips = rawSession.comparesTips === true
  // Never thrown: with no number a press goes out all the same, and the server
  // compares it by its age.
  const number = useSteadyState(
    api.balance.tipRevision,
    isAuthenticated ? {} : 'skip'
  )
  const hasBalance = !!rawSession && rawSession.status !== 'none'
  // A signed-out visitor's tip button states an amount from public terms.
  const publicTerms = useSteadyQuery(
    api.balance.publicTipTerms,
    !isLoading && !isAuthenticated ? {} : 'skip',
    { lasting: 'throw', callerIndependent: true }
  )
  const reader = usePaginatedQuery(
    api.activity.mine,
    isAuthenticated && hasBalance ? { role: 'reader' } : 'skip',
    { initialNumItems: READER_PAGE }
  )
  const readerRef = useRef<unknown[] | undefined>(undefined)
  readerRef.current = reader.results
  // Whether the reader's activity has loaded its first page.
  const readerListedRef = useRef(false)
  readerListedRef.current = reader.status !== 'LoadingFirstPage'
  const prepareTip = useMutation(api.tabs.prepareTip)
  const releasePrepare = useMutation(api.tabs.releasePrepare)
  const submitTip = useMutation(api.tabs.submitTip)
  const seenSavedTip = useMutation(api.savedTips.seen)
  const stopKey = useMutation(api.tabs.prepareRevokeKey)
  const checkTipRequests = useMutation(api.tabs.checkTipRequests)

  const outbox = pageOutbox()
  const outboxVersion = useSyncExternalStore(
    outbox.subscribe,
    outbox.version,
    () => 0
  )
  // A page shown again (after a freeze, from the back-forward cache) reads
  // the outbox again: another tab may have changed it with no event here.
  const [shown, setShown] = useState(0)
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') setShown((n) => n + 1)
    }
    document.addEventListener('visibilitychange', again)
    window.addEventListener('pageshow', again)
    return () => {
      document.removeEventListener('visibilitychange', again)
      window.removeEventListener('pageshow', again)
    }
  }, [])
  // Records of tips' ids older than a day go: on start, then hourly.
  useEffect(() => {
    sweepTipIds()
    const id = window.setInterval(() => sweepTipIds(), 60 * 60 * 1000)
    return () => window.clearInterval(id)
  }, [])
  const userId = rawSession?.userId ?? null
  // The pair the server answered for. Everything this engine publishes or
  // sends is bound to it, and only while the session token names it too.
  const pair =
    rawSession?.userId && rawSession.sessionId
      ? pairOf(rawSession.userId, rawSession.sessionId)
      : null
  const pairRef = useRef(pair)
  pairRef.current = pair
  // Signed in, but the server answers no session (no user row for this
  // token): the views say payments are unavailable instead of loading for
  // ever, and come back when an answer arrives (the query stays live).
  const noSession = useRef(false)
  useEffect(() => {
    if (isAuthenticated && !isLoading && rawSession === null) {
      noSession.current = true
      paymentsStore.fail()
    } else if (rawSession && noSession.current) {
      noSession.current = false
      paymentsStore.set({ engine: 'ready' })
    }
  }, [isAuthenticated, isLoading, rawSession])
  // Unmounted (sign-out, or loaded again): the unavailable it set for a
  // missing session goes with it, so the next account does not read
  // unavailable while its own answer loads.
  useEffect(
    () => () => {
      if (noSession.current && paymentsStore.get().engine === 'failed')
        paymentsStore.set({ engine: 'ready' })
    },
    []
  )
  const owner = useStoreValue((s) => s.owner)
  /** The pair the session token names, as last read. */
  const named = useStoreValue((s) => s.session)
  const live = useStoreValue((s) => bindingHolds(s, pair))
  // Before any watcher publishes (their effects run after this layout
  // effect): the store holds this pair's figures, nobody else's. Claimed
  // whenever the store is unclaimed (another tab's sign-in cleared it) and
  // whenever the answer changes, so A, then B, then A again recovers.
  // - Only once the shell says "signed in": saying it clears the store, and
  //   the answer can be drawn together with it, so a claim made before is
  //   lost and nothing would make it again. Nor for a reader who just
  //   signed out.
  // - Only for the pair the session token names, read again when it names
  //   another: a claim for A would drop the press B has waiting here.
  const signedIn = useStoreValue((s) => s.auth === 'signed-in')
  useLayoutEffect(() => {
    if (!signedIn || !pair) return
    if (named !== pair) paymentsStore.readSession()
    if (paymentsStore.get().session === pair && owner !== pair)
      paymentsActions.claim(pair)
  }, [signedIn, pair, owner, named])
  // This load of the page: a new one when it comes back from where the
  // browser kept it. Only the tips pressed on it are sent from here
  // (lib/payments/pageLoad.ts).
  const mark = useSyncExternalStore(
    pageLoad.subscribe,
    pageLoad.mark,
    pageLoad.mark
  )
  const entries = useMemo(
    () =>
      userId && pair
        ? outbox.list(userId).map((entry) => entryFor(entry, pair, mark))
        : [],
    [outbox, userId, pair, mark, outboxVersion, shown] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const ownEntries = useMemo(
    () => entries.filter((entry) => !entry.leftover),
    [entries]
  )
  // The session lists only the newest accepted ids; ask about this device's
  // own unanswered tips by id, wherever they are in the reader's history. And
  // about those that a button here offers again: one can have gone in another
  // tab.
  const ownIds = [
    ...new Set([...entries.flatMap(idsOf), ...tipOffers.ids(pair)]),
  ].slice(0, ASK_GROUP)
  const acceptedOwn = useSteadyQuery(
    api.balance.acceptedRequests,
    isAuthenticated && ownIds.length > 0 ? { requestIds: ownIds } : 'skip',
    { lasting: 'throw' }
  )
  const acceptedKey = acceptedOwn?.join(',') ?? ''
  const session = useMemo(
    () =>
      rawSession && acceptedOwn && acceptedOwn.length > 0
        ? {
            ...rawSession,
            recentRequestIds: [
              ...new Set([...rawSession.recentRequestIds, ...acceptedOwn]),
            ],
          }
        : rawSession,
    [rawSession, acceptedKey] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const recent = session?.recentRequestIds.join(',') ?? ''
  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true
  )
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), CLOCK_MS)
    return () => window.clearInterval(id)
  }, [])

  // Everything below belongs to one reader: the user id and the verified
  // address. A change of either (sign-out included) drops the signer, the
  // device reading, the job map and the queue at once.
  const address = session?.status === 'open' ? session.accountAddress : null
  const binding = useMemo<QueueBinding | null>(
    () => (userId && address ? { userId, readerAddress: address } : null),
    [userId, address]
  )
  const bindingKey = binding ? `${binding.userId}|${binding.readerAddress}` : ''

  const [signerState, setSignerState] = useState<{
    key: string
    signer: Signer
  } | null>(null)
  const [readingState, setReadingState] = useState<{
    key: string
    devicesKey: string
    reading: DeviceReading
  } | null>(null)
  const [loadFailed, setLoadFailed] = useState<string | null>(null)
  const signer = signerState?.key === bindingKey ? signerState.signer : null
  const reading = readingState?.key === bindingKey ? readingState.reading : null

  useEffect(() => {
    // Nothing of the previous reader survives a change of reader.
    setSignerState(null)
    setReadingState(null)
    if (!binding) return
    const key = bindingKey
    let alive = true
    const cancel = whenIdle(() => {
      import('@/lib/payments/live/signer')
        .then((m) => {
          if (alive)
            setSignerState({
              key,
              signer: m.createSigner(binding.readerAddress),
            })
        })
        .catch(() => alive && setLoadFailed(key))
    })
    return () => {
      alive = false
      cancel()
    }
  }, [bindingKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const devicesKey = (session?.devices ?? [])
    .map(
      (d) =>
        `${d.keyId}:${d.publicKey}:${d.revoked}:${d.validUntilLedger}:${d.granted === true}`
    )
    .join(',')

  // Before a sign-out, Quilltip stops accepting tips under this browser's
  // keys for this reader (shell/signOut/pocket.ts runs it, bounded).
  useEffect(() => {
    if (!signer || !binding) return
    // Only the reader this engine is bound to, only live keys held here; a
    // stop an earlier sign-out did not confirm is tried again now.
    return bindSignOutStop({
      userId: binding.userId,
      live: (session?.devices ?? [])
        .filter((d) => !d.revoked)
        .map((d) => d.keyId),
      heldKeyIds: () => signer.heldKeyIds(),
      stop: (keyId) =>
        stopKey({ keyId, readerAddress: signer.scope.readerAddress }),
    })
  }, [signer, bindingKey, devicesKey, stopKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // A device still being checked (a failed read among them) is read again
  // after a while, not only when the server's answer changes: after 5 s,
  // then less often, up to every 5 minutes, while it stays so. Meanwhile
  // the bar says tipping is not available now and takes no press.
  const [readAgain, setReadAgain] = useState(0)
  const readWait = useRef(READ_AGAIN_MS)
  // Any other device is read again each minute while the page is seen, and
  // once when it is seen again: storage a browser refused once may answer
  // again, and a sent key may have run out of time. Nothing goes to the
  // server for it, but for a stop of an older key that is still due.
  const minute = useSeenMinute()
  useEffect(() => {
    if (!signer || !session || session.status !== 'open') return
    if (signer.scope.readerAddress !== address) return
    const key = bindingKey
    let alive = true
    let again = 0
    void signer
      .deviceState(session.devices, session.ledger, Date.now())
      .then((reading) => {
        // A late answer for a reader no longer bound acts on nothing.
        if (!alive) return
        setReadingState({ key, devicesKey, reading })
        if (reading.state === 'checking') {
          again = window.setTimeout(
            () => setReadAgain((n) => n + 1),
            readWait.current
          )
          readWait.current = Math.min(readWait.current * 2, 300_000)
        } else readWait.current = READ_AGAIN_MS
        // A new approval this browser sent is bound now: its older keys
        // go, even when the sheet that sent it was closed meanwhile.
        return signer.retireAfterBind?.((keyId) =>
          stopKey({ keyId, readerAddress: signer.scope.readerAddress })
        )
      })
      .catch(() => {})
    return () => {
      alive = false
      window.clearTimeout(again)
    }
    // Recheck when the device or the ledger changes and each minute,
    // independently of price updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    signer,
    devicesKey,
    session?.ledger?.sequence,
    session?.ledger?.closedAt,
    minute,
    readAgain,
  ])

  const device: DeviceState = !hasBalance
    ? 'unavailable'
    : loadFailed === bindingKey
      ? 'unavailable'
      : !reading
        ? 'loading'
        : reading.state

  // Tips in flight, by request id, for the current reader only.
  // Kept outside the component (`kept.jobs`), so a remount keeps them.
  const [jobState, setJobStateHere] = useState(() => kept.jobs)
  const setJobState = useCallback(
    (update: (state: typeof kept.jobs) => typeof kept.jobs) => {
      kept.jobs = update(kept.jobs)
      kept.live.onJobs?.(kept.jobs)
    },
    []
  )
  useEffect(() => {
    kept.live.onJobs = setJobStateHere
    setJobStateHere(kept.jobs)
    return () => {
      if (kept.live.onJobs === setJobStateHere) kept.live.onJobs = null
    }
  }, [])
  // Those of a balance that has just stopped taking tips end too, and say so.
  const jobsKey =
    userId && session?.accountAddress
      ? `${userId}|${session.accountAddress}`
      : ''
  // An id that never left can be used again from another tab. Hold the
  // control from the first render of its new entry, before the next check.
  const storedJobs = jobState.key === jobsKey ? jobState.jobs : NO_JOBS
  const jobs = useMemo(() => {
    let current = storedJobs
    for (const entry of entries) {
      if (!entry.leftover) continue
      for (const id of idsOf(entry)) {
        if (storedJobs[id]?.status !== 'failed' || !earlierRefusal(entry, id))
          continue
        if (current === storedJobs) current = { ...storedJobs }
        current[id] = { status: 'checking' }
      }
    }
    return current
  }, [entries, storedJobs])
  // If the other tab drops its entry first, keep waiting for this send's
  // answer. Never replace a newer job that arrived between renders.
  useEffect(() => {
    if (jobs === storedJobs) return
    setJobState((state) => (state === jobState ? { ...state, jobs } : state))
  }, [jobs, storedJobs, jobState, setJobState])
  // What the reader is shown counts a tip from its press on, also while it
  // waits for this load's lock and has no entry yet. For the screen alone:
  // nothing of this list is sent, stored or asked about. Such a press, and its
  // end without an entry, are reports in `jobs`.
  const underWay = useMemo(() => {
    const waits = reservedTips().filter(
      (tip) =>
        tip.pressedFor === pair &&
        !entries.some(({ requestId }) => requestId === tip.requestId)
    )
    return waits.length > 0 ? [...entries, ...waits] : entries
  }, [entries, jobs, pair]) // eslint-disable-line react-hooks/exhaustive-deps

  // A tip this device's key could not sign (`stopClassOf` 'device'): the
  // device is read again, so the control offers set-up, not a retry.
  const deviceStops = Object.entries(jobs)
    .filter(
      ([, job]) => job.status === 'failed' && stopClassOf(job.code) === 'device'
    )
    .map(([id]) => id)
    .join(',')
  useEffect(() => {
    if (deviceStops) setReadAgain((n) => n + 1)
  }, [deviceStops])

  // What a job sees when it runs: always the mounted engine's latest render.
  kept.live.context = {
    binding,
    signer,
    keyId: reading?.state === 'ready' ? reading.keyId : null,
  }
  const isClosed = !!session && session.status !== 'open'
  if (isClosed && !kept.live.closed) kept.live.closings += 1
  kept.live.closed = isClosed
  kept.live.mutations = { prepareTip, releasePrepare, submitTip, seenSavedTip }
  const releaseMutation = useRef(releasePrepare)
  releaseMutation.current = releasePrepare

  const queue = useMemo<SendQueue | null>(() => {
    if (!binding || !pair) return null
    // The same reader and pair after a remount: the same queue.
    const queueKey = `${bindingKey}#${pair}`
    if (kept.queue?.key === queueKey) return kept.queue.queue
    const key = bindingKey
    const report = (requestId: string, job: JobStatus) => {
      if (ENDED.has(job.status))
        noteResult(
          binding.userId,
          [requestId],
          // This load's own, never another tab's under the same id.
          outbox
            .list(binding.userId)
            .find(
              (entry) =>
                idsOf(entry).includes(requestId) &&
                pressedOn(entry, pageLoad.mark())
            )
        )
      setJobState((state) =>
        state.key === key
          ? { key, jobs: { ...state.jobs, [requestId]: job } }
          : state
      )
    }
    const rule = ruleOf(pair)
    const made = createSendQueue(binding, {
      context: () => kept.live.context,
      rule,
      // Read when each job starts: the token is read again, so a send
      // queued behind one in flight never starts under another pair.
      mayStart: () => paymentsActions.bound(pair),
      // The page looks at its session again after a sleep, with the same
      // token: whoever it names then is the answer, not the wait for it.
      away: () => {
        const here = paymentsActions.bound(pair)
        const { auth, session } = paymentsStore.get()
        if (auth === 'signed-out' || session !== pair) return 'gone'
        return here && kept.live.closed ? 'closed' : 'asking'
      },
      onAway: (look) => {
        kept.live.looks.add(look)
        const stop = paymentsStore.subscribe(look)
        return () => {
          kept.live.looks.delete(look)
          stop()
        }
      },
      closings: () => kept.live.closings,
      // This page has said how it ended, but its word to the server was lost
      // (shell/savedTip.ts): told again, so that the next press is a tip.
      onUntoldSavedTip: (requestId) => {
        if (!saidSavedTips.has(requestId)) return false
        kept.live.mutations!.seenSavedTip({ requestId }).catch(() => {})
        return true
      },
      mine: (entry) => pressedOn(entry, pageLoad.mark()),
      outbox,
      convex: {
        // A first tip's own prepare, made by its gift ask, once; every
        // other prepare asks the server.
        prepareTip: (args) => {
          const made = kept.firstPrepared.take(args)
          if (made) return Promise.resolve(made)
          return sentOnce('tabs:prepareTip', args.requestId, args.pressId, () =>
            kept.live.mutations!.prepareTip({
              ...args,
              expectedReader: {
                userId: binding.userId as Id<'users'>,
                readerAddress: binding.readerAddress,
              },
              articleId: args.articleId as Id<'articles'>,
            })
          )
        },
        releasePrepare: ({ prepareId, ...args }) =>
          kept.live.mutations!.releasePrepare({
            ...args,
            ...(prepareId
              ? { prepareId: prepareId as Id<'tips'> | Id<'highlightTips'> }
              : {}),
          }),
        submitTip: (args) =>
          sentOnce('tabs:submitTip', args.prepareId, args.pressId, () =>
            kept.live.mutations!.submitTip({
              ...args,
              prepareId: args.prepareId as Id<'tips'> | Id<'highlightTips'>,
            })
          ).then((a) => ({ ...a, receiptId: a.receiptId as string })),
      },
      newRequestId: rule.newId,
      report,
      noteIds: (ids) => writeTipIds(binding.userId, ids),
    })
    kept.queue = { key: queueKey, queue: made }
    return made
  }, [bindingKey, pair]) // eslint-disable-line react-hooks/exhaustive-deps
  // Who is here, or this browser's key, was read again: the jobs that wait
  // for it look.
  useEffect(() => {
    for (const look of [...kept.live.looks]) look()
  }, [binding, signer, session?.status])
  // A new reader or session gets a new queue; the old one stops. (Not on
  // effect cleanup: a development remount must keep the queue it made.) A
  // render with no reader stops nothing and keeps what is kept: the page may
  // only look at the session again (`away` says who is here), and the same
  // reader then goes on with the same queue.
  useEffect(() => {
    if (!queue) return
    if (kept.sends !== queue) kept.sends?.dispose()
    kept.sends = queue
    setJobState((state) =>
      state.key === bindingKey ? state : { key: bindingKey, jobs: {} }
    )
  }, [queue]) // eslint-disable-line react-hooks/exhaustive-deps

  const setJob = useCallback(
    (requestId: string, job: JobStatus) =>
      setJobState((state) =>
        state.key === bindingKey
          ? { key: bindingKey, jobs: { ...state.jobs, [requestId]: job } }
          : state
      ),
    [bindingKey, setJobState]
  )

  // Reconcile this load's tips with the server, by each tip's own request id
  // (lib/payments/reconcile.ts): a signed tip, one past its window, or one
  // the server lists as accepted ends only on the server's answer, as sent
  // (when the receipt is this tip), found (another receipt) or a confirmed
  // refusal. Asked again while any is open, one question at a time.
  // The server's list is an answer too, where the send that asked never heard
  // one (a new session of the reader). Before any waiting press is taken.
  useEffect(() => {
    if (!userId || !session) return
    const listed = new Set(session.recentRequestIds)
    for (const entry of entries) {
      const ids = idsOf(entry)
      if (ids.some((id) => listed.has(id))) noteResult(userId, ids, entry)
    }
  }, [userId, recent, entries]) // eslint-disable-line react-hooks/exhaustive-deps
  const checkIds = useMemo(() => {
    if (!session || session.status === 'none') return []
    const listed = new Set(session.recentRequestIds)
    return idsToCheck(ownEntries, listed, Date.now())
  }, [recent, ownEntries, now]) // eslint-disable-line react-hooks/exhaustive-deps
  // The asked ids the session lists as accepted now: a new one asks at once.
  const listedAsked = checkIds.filter((id) =>
    session?.recentRequestIds.includes(id)
  )
  const checkKey = checkIds.length
    ? `${checkIds.join(',')}|${listedAsked.join(',')}`
    : ''
  const checkMutation = useRef(checkTipRequests)
  checkMutation.current = checkTipRequests
  /** The server's answers for these ids, asked in groups the server takes
   * whole; null when any group could not be asked, or went unanswered for
   * NO_ANSWER_MS. A question lost on the way never settles: given up, it
   * frees the next one, and a late answer is never read. */
  const askInGroups = useCallback(
    async (ids: string[]): Promise<Map<string, RequestAnswer> | null> => {
      const out = new Map<string, RequestAnswer>()
      let limit = 0
      try {
        for (let i = 0; i < ids.length; i += ASK_GROUP) {
          const group = ids.slice(i, i + ASK_GROUP)
          const part = await Promise.race([
            checkMutation.current({
              requestIds: group.filter((id) => !id.startsWith(PREPARE_KEY)),
              prepareIds: group
                .filter((id) => id.startsWith(PREPARE_KEY))
                .map((id) => id.slice(PREPARE_KEY.length)),
            }),
            new Promise<null>((resolve) => {
              limit = window.setTimeout(() => resolve(null), NO_ANSWER_MS)
            }),
          ])
          window.clearTimeout(limit)
          if (!part) return null
          for (const a of part as RequestAnswer[]) out.set(a.requestId, a)
        }
        return out
      } catch {
        window.clearTimeout(limit)
        return null
      }
    },
    []
  )
  useEffect(() => {
    if (!checkKey || !userId || !pair) return
    const ids = checkKey.split('|')[0]!.split(',')
    const forUser = userId
    let alive = true
    let timer = 0
    let wait = RESUME_EVERY_MS / 2
    // One question at a time for these ids. A new set (another tip, or one
    // the session now lists as accepted) asks at once, never behind an
    // older question that may have been lost on the way; that one's answer
    // is not read (`alive`). A page shown again also asks at once: the
    // question still out is then given up, and its answer is not read.
    let asking = 0
    let questions = 0
    const check = (fresh = false) => {
      if (!alive) return
      window.clearTimeout(timer)
      // The tips asked about, as they were when asked: one another tab
      // removes meanwhile is still ended here by its answer.
      const asked = outbox
        .list(forUser)
        .filter((entry) => pressedOn(entry, pageLoad.mark()))
      // Every 10 s at first, at most every 30 s inside a tip's window, and
      // once right after it ends; then up to every 5 minutes.
      wait = nextAskIn(asked, Date.now(), wait)
      timer = window.setTimeout(check, wait)
      if ((asking && !fresh) || !paymentsActions.bound(pair)) return
      const mine = ++questions
      asking = mine
      void askInGroups(ids)
        .then((found) => found && follow(found, askInGroups))
        .then((found) => {
          if (!found || !alive || asking !== mine) return
          if (!paymentsActions.bound(pair)) return
          const now = Date.now()
          for (const entry of asked) {
            const byId = readBy(entry, found, clocksNow(), true)
            let ended = conclude(entry, byId, now)
            if (!ended) continue
            if (ended.job.status === 'failed') {
              // A refusal is decided on the entry as it is now, never on
              // the copy taken before the question.
              const fresh = outbox
                .list(forUser)
                .find((e) => e.requestId === entry.requestId)
              if (!stillAsAsked(entry, fresh)) continue
              ended = conclude(fresh!, byId, now)
              if (!ended || ended.job.status !== 'failed') continue
            }
            // Kept when storage refuses the removal: asked again later.
            if (!outbox.remove(ended.requestId)) continue
            // One that waits in Balance goes from there: it says how it ended.
            if (waitsForReader(entry, pair)) {
              const outcome = fromBalanceOutcome(ended.job)
              endEarlier(entry, idsOf(entry), outcome, true)
            }
            noteResult(forUser, idsOf(entry), entry)
            ruleOf(pair).concluded(entry, idsOf(entry), ended.job)
            // The control waits on the id it was pressed with; after a fresh
            // prepare that is the tip's first id.
            for (const id of idsOf(entry)) setJob(id, ended.job)
          }
        })
        .finally(() => {
          if (asking === mine) asking = 0
        })
    }
    // A page shown again asks at once, even while a question is out.
    const onShow = () => {
      if (document.visibilityState === 'visible') check(true)
    }
    document.addEventListener('visibilitychange', onShow)
    check()
    return () => {
      alive = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [checkKey, userId, pair]) // eslint-disable-line react-hooks/exhaustive-deps

  // The tips of other page loads: asked about, and closed where they are
  // still open. Never sent from here (lib/payments/leftovers.ts).
  const sessionRef = useRef(session)
  sessionRef.current = session
  const setJobRef = useRef(setJob)
  setJobRef.current = setJob
  /** A tip of an earlier load ended. A control on this page that was pressed
   * for it (the page came back) says so itself; else it is told once.
   *
   * One that was sent from Balance, or that waited there (`waited`), is told
   * there while its reader is there: a control for it stands behind. With
   * Balance closed, a control on the page that names it says it. One that is
   * not on the page now says it if it comes back, so no bar does. Its reader
   * may never go back there: until then the end is kept, and Balance says it
   * if it opens first. */
  const endEarlier = useCallback(
    (
      entry: OutboxEntry,
      ids: string[],
      outcome: EarlierOutcome | null,
      waited = false
    ) => {
      if (!pair || !outcome) return
      const { watches, registrations: here } = paymentsStore.get()
      const balanceOpen = watches.reader > 0
      const sent = ids.filter((id) => kept.fromBalance.delete(id)).length > 0
      const end = { pair, ids, entry, outcome }
      if (sent || waited) {
        const names = (phase: TipPhase | undefined) =>
          !!phase &&
          (awaitsJob(phase) || phase.phase === 'failed') &&
          ids.includes(phase.requestId ?? '')
        const onPage = Object.keys(here).some((id) => names(phases.current[id]))
        const held = Object.values(tipStateRef.current).some(({ phase }) =>
          names(phase)
        )
        if (!balanceOpen && onPage) return earlierEnds.note(ids)
        return earlierEnds.add(end, balanceOpen || waited || held)
      }
      const pressedHere = Object.values(phases.current).some(
        (phase) =>
          awaitsJob(phase) &&
          ids.includes(phase.requestId) &&
          !('earlier' in phase && phase.earlier)
      )
      if (pressedHere) return earlierEnds.note(ids)
      earlierEnds.add(end, balanceOpen)
    },
    [pair]
  )
  const leftovers = useRef<Leftovers | null>(null)
  useEffect(() => {
    if (!userId || !pair) return
    const rule = ruleOf(pair)
    const made = createLeftovers({
      list: () =>
        outbox
          .list(userId)
          .filter((entry) => !pressedOn(entry, pageLoad.mark())),
      outbox,
      counted: (entry) =>
        idsOf(entry).some((id) =>
          sessionRef.current?.recentRequestIds.includes(id)
        ),
      moreIds: (entry) => readTipIds(userId, entry.requestId)?.ids ?? [],
      ask: askInGroups,
      // In the name of the press that had it, under each of its ids.
      close: async ({ requestId, prepareId }, entry) => {
        let limit = 0
        try {
          const closed = await Promise.race([
            releaseMutation.current({
              requestId,
              ...rule.names(entry),
              ...(prepareId
                ? { prepareId: prepareId as Id<'tips'> | Id<'highlightTips'> }
                : {}),
            }),
            new Promise<null>((resolve) => {
              limit = window.setTimeout(() => resolve(null), NO_ANSWER_MS)
            }),
          ])
          return closed === null ? null : closed === true
        } catch (error) {
          // A refusal is an answer: it was not closed. Anything else is none.
          return convexErrorCode(error) ? false : null
        } finally {
          window.clearTimeout(limit)
        }
      },
      mayAsk: () => !pageLoad.away() && paymentsActions.bound(pair),
      report: (ids, job, entry) => {
        if (job.status === 'checking') {
          earlierEnds.note(ids)
          // Never over an end this page has said already.
          for (const id of ids)
            if (!ENDED.has(kept.jobs.jobs[id]?.status ?? ''))
              setJobRef.current(id, job)
          return
        }
        noteResult(userId, ids, entry)
        rule.concluded(entry, ids, job)
        endEarlier(entry, ids, earlierOutcome(job))
        for (const id of ids) setJobRef.current(id, job)
      },
      neverLeft: rule.leaves,
    })
    leftovers.current = made
    return () => {
      made.stop()
      if (leftovers.current === made) leftovers.current = null
    }
  }, [userId, pair, mark, outbox, askInGroups, endEarlier])
  const leftoverKey = entries
    .filter((entry) => entry.leftover)
    .map((entry) => entry.requestId + ':' + sendingOf(entry))
    .join(',')
  // At once for a new one, and when the session lists another accepted tip.
  useEffect(() => {
    if (leftoverKey) leftovers.current?.check()
  }, [leftoverKey, recent, userId, pair, mark])
  // A page shown again asks at once, even while a question is out.
  useEffect(() => {
    if (shown) leftovers.current?.check(true)
  }, [shown])
  // The lock of this load stands for a tip with no end: gone with the last.
  useEffect(() => {
    if (userId) letGoUnused(outbox, userId)
  }, [userId, entries, outbox])
  // Nothing of another reader or session is told here.
  useEffect(() => earlierEnds.keepOnly(pair), [pair])

  // An account switch away: the last pair's unsigned tips are kept, but
  // never sent by themselves again. They wait for their reader, who sees
  // them in Balance and sends one with a press (sendWaiting). Not before
  // somebody is named: the page may only look at its session again, and the
  // same one goes on with its tips. Nothing goes out meanwhile (`away`).
  //
  // So are those of the same reader once another wallet is linked, or none:
  // they were pressed for the balance of the wallet before, and its queue has
  // stopped. Every press from before ends too, also one that is still held
  // down: none of them is a tip of the new wallet. Before the tips of this
  // load run again and before a waiting press is taken (both below). A signed
  // tip that may have left stays as it is: only the server's answer ends it.
  const wallet = rawSession?.accountAddress ?? null
  const lastPairForOutbox = useRef(pair)
  useEffect(() => {
    if (!pair || !userId) return
    const last = lastPairForOutbox.current
    lastPairForOutbox.current = pair
    const before = kept.wallet?.userId === userId ? kept.wallet : null
    // The first one that is linked ends nothing: a first tip is for that one.
    const relinked = !!before?.address && before.address !== wallet
    if (relinked) {
      // No tip ended, but what its reader pressed for did.
      noteWalletChange(userId)
      paymentsActions.letGoPresses()
    }
    kept.wallet = {
      userId,
      address: wallet,
      since: relinked ? Date.now() : (before?.since ?? -Infinity),
    }
    const from = relinked ? userId : last !== pair ? readerOf(last) : null
    if (!from) return
    for (const entry of outbox.list(from))
      if (!entry.submit && !entry.waiting && pressedOn(entry, pageLoad.mark()))
        outbox.update(entry.requestId, { waiting: true })
  }, [pair, userId, wallet, outbox])

  // Run this load's unanswered tips again while the page is open.
  useEffect(() => {
    if (device !== 'ready' || !queue) return
    const resume = () => {
      // An early exit only: each job checks the binding again when it
      // starts (the queue's mayStart), which is the guard.
      if (!paymentsActions.bound(pair)) return
      for (const entry of unansweredEntries(ownEntries, session)) {
        if (entry.waiting) continue
        // A second press changes the outbox before the subscription has
        // necessarily seen the first receipt. A positive answer already
        // reached this account. Keep reconciling it without resubmitting.
        if (
          entry.submit &&
          kept.jobs.key === jobsKey &&
          kept.jobs.jobs[entry.requestId]?.status === 'sent'
        )
          continue
        queue.enqueue(entry)
      }
    }
    resume()
    const id = window.setInterval(resume, RESUME_EVERY_MS)
    return () => window.clearInterval(id)
  }, [device, ownEntries, recent, queue, pair, jobsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // A press on Send for a waiting tip: sent once, now, for its reader.
  const waitingSends = useStoreValue((s) => s.waitingSends)
  useEffect(() => {
    if (waitingSends.length === 0) return
    // Not kept for a balance that opens again: the tip stays in Balance.
    if (isClosed) return void paymentsActions.takeWaiting(null)
    if (!queue || !userId || !pair) return
    const { closings } = kept.live
    for (const { requestId, down } of paymentsActions.takeWaiting(pair)) {
      // It stays in Balance as it was, with its button.
      const missed = () => paymentsActions.missWaiting(requestId, pair)
      // The finger went down while another wallet was linked.
      if (down.wall <= (kept.wallet?.since ?? -Infinity)) {
        missed()
        continue
      }
      const waited = waitsBehind()
      const seen = tipNumber.at(pair, down.steady ?? -Infinity)
      let press: TipPress | undefined
      const now = (): OutboxEntry | null => {
        if (!isQueueNow(queue)) return null
        const entry = outbox.list(userId).find((e) => e.requestId === requestId)
        if (!entry || !waitsForReader(entry, pair)) return null
        if (!pressedOn(entry, pageLoad.mark())) return null
        const { waiting: _sent, ...rest } = entry
        // A press of its own, that goes on with this tip. What an earlier one
        // signed for it never left, and is not sent in the name of this one.
        press ??= ruleOf(pair).again(entry, { down, seen, waited })
        const clocks = clocksNow()
        return {
          ...rest,
          press,
          submit: undefined,
          pressedFor: pair,
          // This press sends it, so its age counts from then.
          pressedAt: down.wall,
          freshUntil: clocks.wall + freshForMs(press, clocks),
        }
      }
      const entry = now()
      if (!entry) missed()
      else
        publishTip({
          entry,
          pair,
          outbox,
          now,
          written: (confirmed) => {
            paymentsActions.wroteWaiting(confirmed)
            kept.fromBalance.set(requestId, confirmed)
            takeUpRef.current(confirmed)
            queue.enqueue(confirmed, closings)
          },
          letGo: missed,
        })
    }
  }, [waitingSends, queue, userId, pair, outbox, isClosed])

  // A tip that was sent from Balance and refused since. Its row is gone, and no
  // button was pressed for it: its end is told as an earlier load's is. One
  // that was stopped before it left waits there again: its press sent nothing.
  useEffect(() => {
    if (!pair || !userId) return
    for (const [id, entry] of kept.fromBalance) {
      // As it is stored now: a press of this very moment wrote it since.
      const stored = outbox.list(userId).find((e) => idsOf(e).includes(id))
      if (stored && waitsForReader(stored, pair)) {
        paymentsActions.missWaiting(stored.requestId, pair)
        kept.fromBalance.delete(id)
        continue
      }
      // On its way it can get a new id. Its end is told under the last one: a
      // receipt that is open knows the tip by that.
      if (stored) kept.fromBalance.set(id, stored)
      if (entry.userId === userId) {
        // Under any id it had: a later run knows only the one it has now.
        const more = readTipIds(userId, id)?.ids ?? []
        const ids = [...new Set([id, ...more, ...idsOf(entry)])]
        const job = ids
          .map((id) => jobs[id])
          .find((job) => ENDED.has(job?.status ?? ''))
        if (!job) continue
        endEarlier(stored ?? entry, ids, fromBalanceOutcome(job))
      }
      kept.fromBalance.delete(id)
    }
  }, [jobs, entries, outbox, pair, userId, endEarlier])
  useEffect(() => paymentsActions.followMissed(), [entries])

  /** Sends the tip of a press on control `id`: `sending` from here on, also
   * while it waits for the lock of this load. */
  const send = useCallback(
    ({
      id,
      target,
      cents,
      meta,
      begun: { madeAt, ...begun },
      pressPriceUsd,
      pressedAt,
    }: {
      id: string
      target: TipTarget
      cents: Cents
      meta: TipMeta
      begun: Begun
      pressPriceUsd?: number
      pressedAt?: number
    }) => {
      // Never for a pair the session token does not name now. Its callers
      // (a controller's tip() and a taken tap) check this first; this is
      // the net under them, so the outbox never holds an entry made under
      // another pair, and each job checks again when it starts.
      if (
        !session ||
        !binding ||
        !queue ||
        !pair ||
        !paymentsActions.bound(pair)
      )
        return
      // The price of the token this build's Tab moves, never another's
      // (lib/payments/signBounds.ts): the signer checks it again, with the
      // writer the page was rendered with, before it signs.
      const priced = priceForBuildToken(session, buildTokenContractId())
      // For the balance shown at once only; the signer bounds the tip by
      // the checked price above.
      const price = session.prices[0]?.usd ?? 0
      const { shareCode, payTo, ...shown } = meta
      const { requestId } = begun
      const clocks = clocksNow()
      const entry: OutboxEntry = {
        ...begun,
        load: pageLoad.mark(),
        userId: binding.userId,
        pressedFor: pair,
        articleId: target.articleId,
        passage: target.kind === 'passage' ? target.passage : null,
        amountCents: cents,
        estimate: centsToBaseUnits(cents, price).toString(),
        // A press made earlier than this send (a first tip) is judged at
        // its own price: the signer's floor, ceiling and price check read
        // this, so a price that moved since the press is never signed.
        ...('usd' in priced
          ? {
              priceUsd: pressPriceUsd ?? priced.usd,
              priceToken: priced.contractId,
            }
          : {}),
        ...(payTo ? { payTo } : {}),
        // A tip that was asked for before can have a prepare that is too old
        // by now: it is made again before anything is signed.
        ...(madeAt
          ? { freshUntil: clocks.wall + freshForMs({ madeAt }, clocks) }
          : {}),
        createdAt: Date.now(),
        ...(pressedAt !== undefined ? { pressedAt } : {}),
        meta: shown,
        // Saved before anything is sent, so every send of it carries it.
        ...(shareCode ? { shareCode } : {}),
      }
      const { closings } = kept.live
      setJob(requestId, { status: 'sending' })
      // Written once this load holds its lock, so another tab that reads the
      // entry finds that lock taken (lib/payments/publishTip.ts).
      publishTip({
        entry,
        pair,
        outbox,
        now: () => (isQueueNow(queue) ? entry : null),
        written: () => {
          // Kept in the outbox from here, under this request.
          leftTips.take(requestId)
          noteSent(binding.userId, requestId)
          queue.enqueue(entry, closings)
        },
        letGo: (why) => {
          if (why === 'not-sent')
            return setJob(requestId, { status: 'failed', code: 'NOT_SENT' })
          // By its id alone: the jobs here may be another account's by now,
          // and its control is free all the same.
          setJobState((state) => ({
            ...state,
            jobs: { ...state.jobs, [requestId]: { status: 'dropped' } },
          }))
          paymentsActions.missSend(
            id,
            pair,
            why === 'crossed' ? 'earlier' : true
          )
        },
      })
    },
    [session, binding, queue, outbox, setJob, setJobState, pair]
  )

  // The price memory (lib/payments/signBounds.ts): a price this browser
  // loaded at, when it passes the check against what it remembers.
  const loadedPrice = session
    ? priceForBuildToken(session, buildTokenContractId())
    : null
  const loadedUsd = loadedPrice && 'usd' in loadedPrice ? loadedPrice.usd : null
  // Keyed by the reader's address, as the signer reads it.
  const memoryReader = binding?.readerAddress ?? null
  // Noted again when the memory's day ends, as a new page would: the
  // signer allows more against an older memory, and the note moves it at
  // most 1.5× (signBounds.ts). Each note draws again, so the pause below
  // is read from the memory as it is now.
  const [noteRound, setNoteRound] = useState(0)
  useEffect(() => {
    if (!memoryReader || loadedUsd === null) return
    notePrice(memoryReader, loadedUsd, Date.now())
    setNow(Date.now())
    const memory = readPriceMemory(memoryReader)
    // Only a memory that still holds has a day's end to wait for. One the
    // note could not move (an implausible price, or storage that refuses
    // writes) is noted again on the next price or mount, never in a loop.
    if (!memory || priceMemoryEnds(memory) <= Date.now()) return
    const timer = window.setTimeout(
      () => setNoteRound((n) => n + 1),
      Math.min(
        Math.max(0, priceMemoryEnds(memory) - Date.now()) + 1,
        2_147_483_647
      )
    )
    return () => window.clearTimeout(timer)
  }, [memoryReader, loadedUsd, noteRound])
  // Tips from the balance are paused on this device whenever the signer
  // would refuse the price at a press (signBounds.ts, the same inputs):
  // too far from the remembered price, or implausible.
  const pausedUntil =
    memoryReader && loadedUsd !== null
      ? // This moment, as the memory was written with it: the engine's
        // ticking clock can be behind it.
        pricePausedUntil(
          loadedUsd,
          readPriceMemory(memoryReader),
          Math.max(now, Date.now())
        )
      : null

  // While paused, the balance is shown at the remembered price: a figure
  // at a price this device refuses to sign at is not one it believes.
  const pausedPrice =
    pausedUntil && memoryReader
      ? (readPriceMemory(memoryReader)?.usd ?? null)
      : null

  const asOf = useAsOf(online && session !== undefined, now)
  const practiceCutoff = reading?.practiceCutoffLedger
  const ledger = session?.ledger
  const practiceDeadline =
    reading?.practiceKeyHere &&
    readingState?.devicesKey === devicesKey &&
    ledger &&
    practiceCutoff !== undefined &&
    ledger.sequence < practiceCutoff
      ? estimateLedgerTime(practiceCutoff, ledger).getTime()
      : null
  // The displayed approval keeps its own deadline while IndexedDB reads
  // the replacement. Ledger updates may bring that deadline forward.
  useEffect(() => {
    if (practiceDeadline === null) return
    let timer: number
    const schedule = () => {
      const delay = Math.max(0, practiceDeadline - Date.now())
      timer = window.setTimeout(
        () => {
          if (Date.now() < practiceDeadline) return schedule()
          setNow(Date.now())
          setReadAgain((n) => n + 1)
        },
        Math.min(delay, 2_147_483_647)
      )
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [practiceDeadline])
  const practiceKeyHere =
    practiceDeadline !== null && Date.now() < practiceDeadline
  const practiceKeyId = practiceKeyHere ? reading?.practiceKeyId : undefined
  // Said only of the keys the server lists now, with a ledger to judge them
  // by. Where this browser keeps no key, nothing was read (undefined).
  const noPracticeKey =
    readingState?.devicesKey === devicesKey &&
    !!ledger &&
    reading?.practiceKeyHere !== undefined &&
    !practiceKeyHere
  // Practice money for such a phone comes with a new key, after the reader's
  // passkey. So where the server offers it, the browser is first asked
  // whether it can make that key (the first tip's own check): no prompt for
  // money that this phone could not take.
  const newKeyOffered = noPracticeKey && !!session?.practice?.refillNew
  const [makesKeys, setMakesKeys] = useState(false)
  useEffect(() => {
    if (!newKeyOffered || makesKeys) return
    let alive = true
    void keySupport().then((answer) => {
      if (alive && answer === 'yes') setMakesKeys(true)
    })
    return () => {
      alive = false
    }
  }, [newKeyOffered, makesKeys])
  const practiceKeyMissing = noPracticeKey && makesKeys
  // The other devices' live keys, only from a reading of the keys the server
  // lists now: beside an older one, a key this browser has just made would
  // look like another device's.
  const otherIds =
    readingState?.devicesKey === devicesKey
      ? (reading?.otherKeyIds?.join(',') ?? null)
      : null
  const otherKeys = useMemo(
    () =>
      otherIds === null || !address
        ? undefined
        : {
            readerAddress: address,
            keyIds: otherIds === '' ? [] : otherIds.split(',').map(Number),
          },
    [otherIds, address]
  )
  const balance = useMemo(
    () =>
      balanceViewOf({
        authLoading: isLoading,
        signedIn: isAuthenticated,
        session,
        outbox: underWay,
        device,
        deviceKind: reading?.view ?? null,
        locks: crossTabLocksSupported(),
        online,
        now,
        asOf,
        pausedPriceUsd: pausedPrice,
        pricePausedUntil: pausedUntil,
        practiceKeyHere,
        practiceKeyId,
        practiceKeyMissing,
        otherKeys,
      }),
    [
      isLoading,
      isAuthenticated,
      session,
      underWay,
      device,
      reading,
      practiceKeyHere,
      practiceKeyId,
      practiceKeyMissing,
      otherKeys,
      online,
      now,
      asOf,
      pausedPrice,
      pausedUntil,
    ]
  )
  const publicAmounts = useMemo(() => publicChoices(publicTerms), [publicTerms])
  // Balance is on screen: tips of earlier loads that were not sent are told
  // there, until the reader leaves it.
  const balanceOpen = useStoreValue((s) => s.watches.reader > 0)
  useEffect(() => {
    if (!balanceOpen) return
    earlierEnds.takeForBalance()
    return earlierEnds.leftBalance
  }, [balanceOpen])
  const toldEnds = useSyncExternalStore(
    earlierEnds.subscribe,
    earlierEnds.version,
    earlierEnds.version
  )
  const readerActivity = useMemo(
    (): ActivityView => {
      const input = {
        entries: reader.results as ActivityEntry[],
        outbox: underWay,
        session,
        now,
      }
      const view = {
        status:
          !hasBalance && session !== undefined
            ? ('ready' as const)
            : reader.status === 'LoadingFirstPage' || session === undefined
              ? ('loading' as const)
              : ('ready' as const),
        items: readerItemsOf(input),
        canLoadMore: pageState(reader.status).canLoadMore,
        loadingMore: pageState(reader.status).loadingMore,
        loadMore: () => reader.loadMore(READER_PAGE),
      }
      const ends = earlierEnds.inBalance(pair)
      if (ends.length === 0) return view
      const of = (outcome: EarlierOutcome) =>
        ends.flatMap((end) => (end.outcome === outcome ? [end.entry] : []))
      const items = readerItemsOf({
        ...input,
        ...{ notSent: of('not-sent'), stopped: of('stopped') },
        lost: of('lost'),
      })
      return { ...view, withNotSent: { ...view, items } }
    },
    [reader, underWay, session, now, hasBalance, pair, toldEnds] // eslint-disable-line react-hooks/exhaustive-deps
  )

  // Publish the reader's views, only while the binding holds, and again
  // when it holds again (a claim clears them).
  useEffect(() => {
    if (live) paymentsStore.set({ balance, readerActivity })
  }, [balance, readerActivity, live])

  // The reader's tips with no outcome yet, per article: from the outbox,
  // as it is put, renamed, removed or changed by another tab.
  const recovered = useSteadyQuery(
    api.tabs.recentTipOutcomes,
    isAuthenticated && userId ? {} : 'skip'
  )
  const remoteTips =
    recovered?.userId === userId ? recovered?.outcomes : undefined
  const recentAccepted = session?.recentRequestIds
  // A tip this browser asked for and never signed is no tip on its way: the
  // next press sends it (lib/payments/leftTips.ts).
  const left = useSyncExternalStore(
    leftTips.subscribe,
    leftTips.version,
    () => 0
  )
  const pending = useMemo(
    () =>
      pendingByArticle(
        underWay,
        recentAccepted ?? [],
        (id) => ENDED.has(jobs[id]?.status ?? ''),
        remoteTips?.filter(({ requestId }) => !leftTips.has(pair, requestId))
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [underWay, recentAccepted, jobs, remoteTips, pair, left]
  )
  const pendingKey = JSON.stringify(pending)
  useEffect(() => {
    if (live) paymentsStore.set({ pending })
  }, [pendingKey, live]) // eslint-disable-line react-hooks/exhaustive-deps

  // Tip controls: one controller per registered control.
  const registrations = useStoreValue((s) => s.registrations)
  const queuedTaps = useStoreValue((s) => s.queuedTaps)
  const missedTaps = useStoreValue((s) => s.missedTaps)
  const watches = useStoreValue((s) => s.watches)
  // Each control's phase and choice belong to one pair (user and session):
  // kept by pair, so after an account change no control shows or acts on
  // the last account's phase ("Sending", "You have …"), from the first
  // render of the new pair.
  type TipStates = Record<string, { phase: TipPhase; chosen: Cents | null }>
  const [tipStateByPair, setTipStateByPair] = useState<{
    pair: string | null
    all: TipStates
  }>(() =>
    // A remount for the same pair keeps every control's phase.
    kept.tips.pair === pair
      ? { pair, all: kept.tips.all as TipStates }
      : { pair, all: {} }
  )
  // Kept only from a render that has a pair: the first renders after a
  // remount have none, and must not wipe what the pair kept.
  useEffect(() => {
    if (tipStateByPair.pair !== null) kept.tips = tipStateByPair
  }, [tipStateByPair])
  const tipState = tipsFor(tipStateByPair, pair) as TipStates
  const tipStateRef = useRef(tipState)
  tipStateRef.current = tipState
  const setTipState = useCallback((update: (all: TipStates) => TipStates) => {
    // The pair is read when the update is asked for: an update asked for
    // under one pair never lands in another's state.
    const at = pairRef.current
    setTipStateByPair((state) => {
      if (at !== pairRef.current) return state
      const all = tipsFor(state, at) as TipStates
      const next = update(all)
      return state.pair === at && next === state.all
        ? state
        : { pair: at, all: next }
    })
  }, [])
  const [contexts, setContexts] = useState<
    Record<string, { tippable: boolean; reason: string | null } | undefined>
  >({})
  const articleIds = useMemo(
    () => [
      ...new Set(Object.values(registrations).map((r) => r.target.articleId)),
    ],
    [registrations]
  )

  // What this page has seen of each tip, under every id it has had, for a
  // control whose tip leaves the outbox without an end reported here.
  if (pair && kept.seen.pair !== pair)
    kept.seen = {
      pair,
      tips: new Map(),
      firstAsked: new Map(),
      dueSince: new Map(),
    }
  if (pair)
    for (const e of entries) {
      const ids = idsOf(e)
      const was = ids
        .map((id) => kept.seen.tips.get(id))
        .find((x): x is OutboxEntry => !!x)
      const first = e.originId ?? e.requestId
      const tip: OutboxEntry = {
        ...e,
        originId: first === e.requestId ? undefined : first,
        // Once signed, always treated as signed: "none" proves nothing then.
        submit: e.submit ?? was?.submit,
        createdAt: Math.min(e.createdAt, was?.createdAt ?? e.createdAt),
      }
      for (const id of ids) kept.seen.tips.set(id, tip)
    }

  // A control waiting on a tip that has left this browser's outbox with no
  // end reported here (another tab ran it and ended it). First what the
  // other tabs wrote (lib/payments/tipEnds.ts): its end, or ids this page
  // never saw. Then the server, about every id the tip had, decided by the
  // same rules as an entry here (lib/payments/reconcile.ts): Sent only on an
  // acceptance that matches the tip, refused only with proof for every id.
  // Proof by "none": no id the tip ever had holds a prepared row once the
  // server's window and its margin have passed, and the tip never held a
  // voucher. A voucher belongs to a prepared row, and a rename comes only
  // after the first id's prepare; so with "none" for the first id no
  // voucher exists under any id, nothing could be accepted, and nothing
  // was charged. A prepare still on its way in another tab cannot change
  // that: its voucher could be sent only after a save into the entry, and
  // the entry is gone.
  // A press that waits for this load's lock is no such tip.
  const known = new Set(underWay.flatMap(idsOf))
  const orphans = Object.entries(tipState).flatMap(([id, t]) =>
    awaitsJob(t.phase) &&
    !known.has(t.phase.requestId) &&
    !ENDED.has(jobs[t.phase.requestId]?.status ?? '')
      ? [{ id, phase: t.phase }]
      : []
  )
  const orphanIds = orphans.map((o) => o.phase.requestId).sort()
  const orphanListed = orphanIds.filter((id) =>
    session?.recentRequestIds.includes(id)
  )
  // One of them another tab of this browser showed never to have left: the
  // next press of it goes under its id (lib/payments/leftTips.ts).
  const orphanLeft = orphanIds.filter((id) =>
    leftTips.isOf(pair, id, kept.seen.tips.get(id)?.press?.id)
  )
  const orphanKey = orphanIds.length
    ? `${orphanIds.join(',')}|${orphanListed.join(',')}|${orphanLeft.join(',')}`
    : ''
  const orphansRef = useRef(orphans)
  orphansRef.current = orphans
  useEffect(() => {
    if (!orphanKey || !pair || !userId) return
    const forUser = userId
    let alive = true
    let timer = 0
    let wait = RESUME_EVERY_MS / 2
    const ask = () => {
      if (!alive || !paymentsActions.bound(pair)) return
      window.clearTimeout(timer)
      const now = Date.now()
      const tips = orphansRef.current.flatMap(({ id, phase }) => {
        const pressed = phase.requestId
        // Every id the tip has had, as the tab that ran it wrote them.
        const record = readTipIds(forUser, pressed, undefined, now)
        const reg = paymentsStore.get().registrations[id]
        const seen =
          [pressed, ...(record?.ids ?? [])]
            .map((x) => kept.seen.tips.get(x))
            .find((x): x is OutboxEntry => !!x) ?? null
        // Not seen here: counted from the first question about it.
        if (!kept.seen.firstAsked.has(pressed))
          kept.seen.firstAsked.set(pressed, now)
        const base: OutboxEntry | null =
          seen ??
          (reg
            ? {
                requestId: pressed,
                userId: forUser,
                articleId: reg.target.articleId,
                passage:
                  reg.target.kind === 'passage' ? reg.target.passage : null,
                amountCents: phase.amount.cents,
                estimate: '0',
                createdAt: kept.seen.firstAsked.get(pressed)!,
                meta: { articleTitle: '', writerName: '', href: null },
              }
            : null)
        if (!base) return []
        // Ids another tab wrote that this page never saw: asked about too.
        const extra = (record?.ids ?? []).filter(
          (x) => !idsOf(base).includes(x)
        )
        const last = extra.at(-1)
        const entry: OutboxEntry = last
          ? {
              ...base,
              requestId: last,
              originId: record!.ids[0] !== last ? record!.ids[0] : undefined,
            }
          : base
        return [
          {
            pressed,
            earlier: phase.phase === 'checking' && phase.earlier === true,
            entry,
            ids: [
              ...new Set([pressed, ...(record?.ids ?? []), ...idsOf(entry)]),
            ],
            // Only a live record lists every id: without one, nothing here
            // can prove a refusal.
            complete: record !== null,
          },
        ]
      })
      // A renamed id can still be accepted until the last run's start plus
      // its own window and margin: asked about as often until then.
      wait = nextAskIn(
        tips.map((t) => ({ createdAt: t.entry.createdAt + OUTBOX_TTL_MS })),
        now,
        wait
      )
      timer = window.setTimeout(ask, wait)
      const end = (t: (typeof tips)[number], job: JobStatus) => {
        noteResult(forUser, t.ids)
        ruleOf(pair).concluded(t.entry, t.ids, job)
        if (t.earlier) endEarlier(t.entry, t.ids, earlierOutcome(job))
        for (const id of t.ids) setJob(id, job)
      }
      for (const t of tips)
        if (t.ids.some((id) => leftTips.isOf(pair, id, t.entry.press?.id)))
          end(t, { status: 'failed', code: EXPIRED_CONFIRMED })
      if (tips.length === 0) return
      const keys = [
        ...new Set(tips.flatMap((t) => [...t.ids, ...keysOf(t.entry)])),
      ]
      const heard = askInGroups(keys).then(
        (found) => found && follow(found, askInGroups)
      )
      void heard.then((found) => {
        if (!alive || !paymentsActions.bound(pair) || !found) return
        for (const t of tips) {
          const ownLoad = pressedOn(t.entry, pageLoad.mark())
          const answers = readBy(t.entry, found, clocksNow(), ownLoad)
          // Every id it had must prove a refusal, and only a live record
          // can say which ids those are; an acceptance under any ends it.
          const at = Date.now()
          const ended = conclude(t.entry, answers, at, t.ids, t.complete)
          if (ended) {
            end(t, ended.job)
            continue
          }
          // The reader's own activity, from the server: a receipt under one
          // of its ids is this tip, accepted.
          const activity = (readerRef.current ?? []) as ActivityEntry[]
          const own = activity.find(
            (e) => e.requestId && t.ids.includes(e.requestId)
          )
          if (own) {
            end(t, { status: 'sent' })
            continue
          }
          // Not every id is known here, and no id the tip may have had can
          // still be accepted. Only an id proves anything: with no row
          // under one of its ids, it cannot be confirmed here, and the page
          // says nothing about whether money moved. A row with the same
          // line and amount may be another press, so it is never taken as
          // this tip. The end waits for the activity list to load, at most
          // ACTIVITY_WAIT_MS from when it was first due: a list that has not
          // loaded is not a fact.
          if (
            t.complete ||
            at <= t.entry.createdAt + OUTBOX_TTL_MS + SERVER_WINDOW_MS
          )
            continue
          if (!kept.seen.dueSince.has(t.pressed))
            kept.seen.dueSince.set(t.pressed, at)
          if (
            readerListedRef.current ||
            at - kept.seen.dueSince.get(t.pressed)! > ACTIVITY_WAIT_MS
          )
            end(t, { status: 'unconfirmed' })
        }
      })
    }
    const onShow = () => {
      if (document.visibilityState === 'visible') ask()
    }
    document.addEventListener('visibilitychange', onShow)
    // After a moment: the outbox change and the job report race.
    timer = window.setTimeout(ask, 1_000)
    return () => {
      alive = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [orphanKey, pair, userId]) // eslint-disable-line react-hooks/exhaustive-deps

  // A control whose target has a tip this browser has not heard back about
  // (after a reload, or a remount that kept nothing) starts at "checking":
  // a press never makes a second tip for it while the first is not known.
  // A tip waiting for its reader's press is not in flight: no hold.
  const pendingFor = useMemo(() => {
    const pending = new Map<string, OutboxEntry>()
    const hasEnd = (entry: OutboxEntry) =>
      ENDED.has(jobs[entry.requestId]?.status ?? '')
    // Two tips can stand at one place: this page's own, whose answer is
    // here, and one of another load with none. The open one holds the button.
    const openFirst = (entry?: OutboxEntry, other?: OutboxEntry) =>
      other && (!entry || (hasEnd(entry) && !hasEnd(other))) ? other : entry
    for (const entry of unansweredEntries(underWay, session)) {
      if (entry.waiting || (entry.leftover && hasEnd(entry))) continue
      const key = targetKey(
        entry.passage
          ? {
              kind: 'passage',
              articleId: entry.articleId as Id<'articles'>,
              passage: entry.passage,
            }
          : {
              kind: 'article',
              articleId: entry.articleId as Id<'articles'>,
            }
      )
      pending.set(key, openFirst(entry, pending.get(key))!)
    }
    // Sign-out and account changes erase the words while an earlier
    // tip may still need an answer. Hold by article and both offsets.
    // Never attribute its receipt to the words shown now.
    return (target: TipTarget) =>
      openFirst(
        pending.get(targetKey(target)),
        target.kind === 'passage'
          ? pending.get(
              targetKey({
                ...target,
                passage: { ...target.passage, text: '' },
              })
            )
          : undefined
      )
  }, [underWay, session, jobs])
  const pendingNow = useRef({ pendingFor, jobs })
  pendingNow.current = { pendingFor, jobs }
  useEffect(() => {
    if (!pair) return
    setTipState((all) => {
      let changed = false
      const next = { ...all }
      for (const [id, reg] of Object.entries(registrations)) {
        const entry = pendingFor(reg.target)
        const t = all[id]
        if (!entry) continue
        // An answer for one earlier tip can leave another at this place.
        // Keep checking without showing a ready button in between.
        if (t && t.phase.phase !== 'idle') {
          const prev = t.phase
          if (
            prev.phase !== 'checking' ||
            !prev.earlier ||
            prev.requestId === entry.requestId ||
            onJob(prev, jobs[prev.requestId]).phase !== 'idle'
          )
            continue
        }
        const phase = checkingOf(entry)
        phases.current[id] = phase
        next[id] = { phase, chosen: t?.chosen ?? null }
        changed = true
      }
      return changed ? next : all
    })
  }, [registrations, pendingFor, jobs, pair, setTipState])

  // Job reports move a control from sending or checking to its end. A
  // press refused because the price rose before its prepare ends as the
  // price pause met at that press while tips are paused here (`onJob`).
  // The session that moved the price reaches this engine before the
  // prepare's answer, so the pause is current when the refusal comes.
  const pricePaused = pausedUntil !== null
  useEffect(() => {
    // A tip put aside for its reader's own press never left: its control
    // says that it was not sent, and takes the next press.
    const aside = new Set(entries.filter((e) => e.waiting).flatMap(idsOf))
    setTipState((all) => {
      let changed = false
      const next = { ...all }
      for (const [id, t] of Object.entries(all)) {
        if (!awaitsJob(t.phase)) continue
        const { requestId } = t.phase
        const job = aside.has(requestId)
          ? ({ status: 'failed', code: 'NOT_SENT' } as const)
          : jobs[requestId]
        const moved = onJob(t.phase, job, pricePaused)
        if (moved !== t.phase) {
          next[id] = { ...t, phase: moved }
          changed = true
        }
      }
      return changed ? next : all
    })
  }, [jobs, entries, pair, pricePaused, setTipState])
  // A control that came back says how its tip ended: Balance, if it opens after
  // that, does not say it too.
  useEffect(() => {
    if (balanceOpen) return
    for (const id of Object.keys(registrations)) {
      const phase = tipState[id]?.phase
      if (phase?.phase === 'failed' && phase.requestId)
        earlierEnds.told(phase.requestId)
    }
  }, [registrations, tipState, balanceOpen])

  const sendRef = useRef(send)
  sendRef.current = send
  // The phase a tap sees at once, before React renders the last tap's, and
  // the choices by target: both for the current pair only, cleared in the
  // render that sees a new pair.
  const phases = useRef<Record<string, TipPhase>>({})
  const balanceRef = useRef(balance)
  balanceRef.current = balance
  const chosenByTarget = useRef<Record<string, Cents>>({})
  const refsPair = useRef(pair)
  if (refsPair.current !== pair) {
    refsPair.current = pair
    phases.current = {}
    chosenByTarget.current = {}
  }

  /** The tip goes out again. A control that still says of this same tip that it
   * was not sent takes it up, as one that comes now does: from here on it says
   * how the tip ends, and takes no press before that. So does a control that is
   * not on the page now, for its phase is kept until it comes back. Its target
   * is not known here, only the ids of its press and what this page saw of
   * them. */
  const takeUp = (entry: OutboxEntry) => {
    const tipOf = (e: OutboxEntry) => choiceKey({ ...e, highlight: e.passage })
    const [tip, ids, phase] = [tipOf(entry), idsOf(entry), checkingOf(entry)]
    const { registrations: here } = paymentsStore.get()
    const seen = kept.seen.tips
    const saysNotSent = (id: string, now: TipPhase | undefined) => {
      if (now?.phase !== 'failed') return false
      const pressed = now.requestId ?? ''
      if (ids.includes(pressed)) return true
      const target = here[id]?.target
      if (target)
        return choiceKey(leftChoiceOf(target, now.amount.cents)) === tip
      const was = seen.get(pressed)
      return !!was && tipOf(was) === tip
    }
    // What a tap sees at once.
    for (const id of Object.keys(here))
      if (saysNotSent(id, phases.current[id])) phases.current[id] = phase
    setTipState((all) => {
      const taken = Object.entries(all).filter(([id, t]) =>
        saysNotSent(id, t.phase)
      )
      if (taken.length === 0) return all
      return {
        ...all,
        ...Object.fromEntries(taken.map(([id, t]) => [id, { ...t, phase }])),
      }
    })
  }
  const takeUpRef = useRef(takeUp)
  takeUpRef.current = takeUp

  // Back online, a control that said "Offline" is ready again; nothing is
  // sent by that.
  useEffect(() => {
    if (!online) return
    for (const [id, phase] of Object.entries(phases.current))
      phases.current[id] = onOnline(phase, true)
    setTipState((all) => {
      let changed = false
      const next = { ...all }
      for (const [id, t] of Object.entries(all)) {
        const moved = onOnline(t.phase, true)
        if (moved !== t.phase) {
          next[id] = { ...t, phase: moved }
          changed = true
        }
      }
      return changed ? next : all
    })
  }, [online, setTipState])

  // Another control on this page can have sent a tip for these words
  // while this control still showed a result. Wait for its answer too.
  // An answer can reach the page before its entry leaves the outbox.
  const afterResult = useCallback((target: TipTarget): TipPhase => {
    const latest = pendingNow.current
    const entry = latest.pendingFor(target)
    return entry && !ENDED.has(latest.jobs[entry.requestId]?.status ?? '')
      ? checkingOf(entry)
      : { phase: 'idle' }
  }, [])
  const heldAtPress = useCallback(
    (id: string, target: TipTarget) => {
      const phase = afterResult(target)
      if (phase.phase !== 'checking') return false
      // Keep Sent or an uncertainty notice until dismissed. A receipt
      // found for a different tip already offers a new press.
      // A retryable control, though, must return to Checking immediately.
      const before = phases.current[id]
      if (
        !before ||
        ['failed', 'found', 'idle', 'offline', 'needs-funds'].includes(
          before.phase
        )
      ) {
        phases.current[id] = phase
        setTipState((all) => ({
          ...all,
          [id]: { phase, chosen: all[id]?.chosen ?? null },
        }))
      }
      return true
    },
    [afterResult, setTipState]
  )

  const controllers = useMemo(() => {
    const out: Record<string, TipController> = {}
    for (const [id, reg] of Object.entries(registrations)) {
      const context = contexts[reg.target.articleId]
      const key = targetKey(reg.target)
      // A choice made before signing in carries over (never raised).
      const t = tipState[id] ?? {
        phase: { phase: 'idle' } as TipPhase,
        chosen: chosenByTarget.current[key] ?? null,
      }
      phases.current[id] = t.phase
      const signedOut = balance.status === 'signed-out'
      // Signed out: the offer from public terms only, never a balance.
      const offered = signedOut
        ? publicAmounts
        : balance.amounts.map((a) => a.cents)
      // Never above the reader's choice (views.ts, `effectiveChoice`).
      const cents = effectiveChoice(t.chosen, offered)
      const blocked = tipBlocked(cents, offered, balance.noAmountReason)
      const early =
        balance.status === 'signed-out' ||
        !!balance.backupClosed ||
        balance.status === 'none' ||
        balance.status === 'closing' ||
        balance.device === 'unavailable' ||
        balance.device === 'needs-setup'
      // Whether the article can take a tip at all comes first, for everyone:
      // no control is offered until it is known.
      const ready =
        context !== undefined &&
        (signedOut
          ? publicTerms !== undefined
          : early ||
            (balance.status === 'ready' && balance.device !== 'loading'))
      const unavailable = ready ? unavailableOf(balance, context) : null
      const setPhase = (phase: TipPhase) =>
        setTipState((all) => ({
          ...all,
          [id]: { phase, chosen: all[id]?.chosen ?? null },
        }))
      const tip: TipController['tip'] = async (options) => {
        // The engine's own check, whoever holds this controller.
        if (!paymentsActions.bound(pair)) return
        paymentsActions.clearMissed(id)
        if (!pair || !ready || unavailable) return
        if (heldAtPress(id, reg.target)) return
        const current = phases.current[id] ?? { phase: 'idle' as const }
        const b = balanceRef.current
        if (cents === null) {
          // No amount fits: nothing is sent; a low balance offers to add money.
          if (blocked === 'balance' && !awaitsJob(current)) {
            const next: TipPhase = {
              phase: 'needs-funds',
              amount: tipAmount(TIP_LADDER[0]),
              available: b.available,
            }
            phases.current[id] = next
            setPhase(next)
          }
          return
        }
        // A first tip goes under the ids and in the name of its gift ask, with
        // that ask's prepare, only if it is that same tip. Any other press
        // goes on with what its button offers, or this browser left, or is a
        // tip of its own (lib/payments/pressRule.ts).
        const clocks = clocksNow()
        const press = {
          down: options ? clocksAt(options, clocks) : clocks,
          seen: options?.seenRevision ?? null,
          waited: !!options?.waited || waitsBehind(),
        }
        const first =
          options?.first &&
          firstTipFor(options.first, reg.target, cents, clocks)
        const rule = ruleOf(pair)
        const begun = first
          ? rule.asked(first, press)
          : rule.begin(leftChoiceOf(reg.target, cents), press)
        // Decided and recorded synchronously: a second tap is ignored.
        const decision = tapOnce(
          phases.current,
          id,
          cents,
          { online: b.online, available: b.available, unavailable },
          begun.requestId
        )
        setPhase(decision.phase)
        if (!decision.send) return
        kept.firstPrepared.offer(begun.requestId, first?.prepared)
        sendRef.current({
          id,
          target: reg.target,
          cents,
          meta: reg.meta,
          begun,
          pressPriceUsd: options?.pressPriceUsd,
          pressedAt: options?.at,
        })
      }
      out[id] = {
        // What this controller sends for: a control can tell a controller
        // made for its previous target from one for what it shows now.
        target: reg.target,
        state: t.phase,
        amount: cents === null || signedOut ? null : tipAmount(cents),
        blocked: signedOut ? null : blocked,
        amounts: signedOut ? [] : balance.amounts,
        signedOut:
          signedOut && cents !== null && unavailable === 'signed-out'
            ? {
                signedOut: true,
                amount: tipAmount(cents),
                amounts: offered.map(tipAmount),
              }
            : null,
        setAmount: (next) => {
          chosenByTarget.current[key] = next
          setTipState((all) => {
            const prev = all[id]?.phase ?? { phase: 'idle' as const }
            return {
              ...all,
              [id]: {
                chosen: next,
                phase: awaitsJob(prev) ? prev : afterResult(reg.target),
              },
            }
          })
        },
        tip,
        tipAgain: async () => {
          // Only from "could not be confirmed", on the reader's own choice:
          // the control is ready for a new tip, which the next press sends
          // through the surface's ordinary press.
          const now = phases.current[id] ?? { phase: 'idle' as const }
          if (now.phase !== 'unconfirmed') return
          const next = afterResult(reg.target)
          phases.current[id] = next
          setPhase(next)
        },
        reset: () =>
          setTipState((all) => {
            const prev = all[id]
            if (!prev || awaitsJob(prev.phase)) return all
            return { ...all, [id]: { ...prev, phase: afterResult(reg.target) } }
          }),
        ready,
        warming: !ready && balance.status !== 'signed-out',
        queued: id in queuedTaps,
        missed: missedTaps[id] ?? false,
        unavailable,
      }
    }
    return out
  }, [
    registrations,
    contexts,
    tipState,
    balance,
    queuedTaps,
    missedTaps,
    publicAmounts,
    pair,
    publicTerms,
    setTipState,
    afterResult,
    heldAtPress,
  ])

  useEffect(() => {
    // Controllers are published only while the binding holds.
    if (!live) return
    paymentsStore.set({ tips: controllers })
    // A tap made before the engine was ready: send it once, for what was
    // pressed (its own target, request id and amount), not for whatever
    // the control shows now. A press never sends an amount other than the
    // one on the button: if the reader's ladder does not offer it, nothing
    // is sent and the control says so (`missed`). The earliest press first:
    // one made after it, on another control, is no tip beside it.
    const waiting = Object.keys(queuedTaps).sort(
      (a, b) => queuedTaps[a]!.at - queuedTaps[b]!.at
    )
    for (const id of waiting) {
      const controller = controllers[id]
      if (!controller?.ready) continue
      const tap = paymentsActions.takeTap(id, pair)
      if (!tap) {
        // The store can drop the press itself if another tab's entry
        // arrived while it waited. Show the same hold as a direct retry.
        const queued = queuedTaps[id]
        if (
          pair &&
          queued?.pair === pair &&
          paymentsStore.get().missedTaps[id] === 'earlier' &&
          controller.target &&
          targetKey(queued.target) === targetKey(controller.target)
        )
          heldAtPress(id, queued.target)
        continue
      }
      if (!pair || controller.unavailable) continue
      if (heldAtPress(id, tap.target)) continue
      const cents = sendablePressedAmount(
        tap.cents,
        controller.amounts.map((a) => a.cents)
      )
      if (cents === null) {
        // "Nothing sent" only where the press could otherwise have gone:
        // a control blocked for another reason (today's limit, no price)
        // keeps that reason's sentence.
        if (controller.blocked === null || controller.blocked === 'balance')
          paymentsActions.missTap(id, tap)
        continue
      }
      const b = balanceRef.current
      // It waited for this code, and no page knew a number for it: the ids are
      // made here, and the one it was given then names the press.
      const begun = ruleOf(pair).begin(leftChoiceOf(tap.target, cents), {
        id: tap.requestId,
        down: clocksAt(tap, clocksNow()),
        seen: null,
        waited: true,
      })
      const decision = tapOnce(
        phases.current,
        id,
        cents,
        { online: b.online, available: b.available, unavailable: null },
        begun.requestId
      )
      setTipState((all) => ({
        ...all,
        [id]: { phase: decision.phase, chosen: all[id]?.chosen ?? null },
      }))
      if (decision.send)
        sendRef.current({
          id,
          target: tap.target,
          cents,
          meta: tap.meta,
          begun,
          pressedAt: tap.at,
        })
    }
  }, [controllers, live]) // eslint-disable-line react-hooks/exhaustive-deps

  // A tip that a button here offers again was accepted, in another tab say:
  // each control for it says so, and takes no press for it any more.
  useLayoutEffect(() => {
    const told: PressTold = ({ choice, ids }) => {
      if (!userId) return false
      let shown = false
      for (const [id, reg] of Object.entries(registrations)) {
        const phase = phases.current[id] ?? { phase: 'idle' as const }
        if (awaitsJob(phase)) {
          // The tip's own job says it there.
          shown ||= ids.includes(phase.requestId)
          continue
        }
        // It says how another tip ended, and offers none.
        if (['sent', 'found', 'unconfirmed'].includes(phase.phase)) continue
        // What this control offers now: its last press, else its amount.
        const cents =
          phase.phase === 'failed'
            ? phase.amount.cents
            : controllers[id]?.amount?.cents
        if (
          cents !== choice.amountCents ||
          choiceKey(leftChoiceOf(reg.target, cents)) !== choiceKey(choice)
        )
          continue
        const sent: TipPhase = {
          phase: 'sent',
          requestId: ids[0]!,
          amount: tipAmount(cents),
        }
        phases.current[id] = sent
        setTipState((all) => ({
          ...all,
          [id]: { phase: sent, chosen: all[id]?.chosen ?? null },
        }))
        shown = true
      }
      if (shown) noteResult(userId, ids)
      return shown
    }
    kept.live.told = told
    return () => {
      if (kept.live.told === told) kept.live.told = null
    }
  })
  // The reader's tip number, for the next press (lib/payments/tipNumber.ts).
  // It counts only beside a balance of the same moment and session, and only
  // once this page has taken in which tips that balance lists: a press never
  // carries a number that says more than its button shows. One step, before
  // the next press can come.
  const signedOut = useStoreValue((s) => s.auth === 'signed-out')
  const revision =
    read.fresh &&
    number.fresh &&
    pair !== null &&
    number.value?.userId === userId &&
    number.value.sessionId === rawSession?.sessionId
      ? number.value.revision
      : null
  useLayoutEffect(() => {
    if (!pair) {
      // Nobody is named: the page may only look at its session again.
      tipNumber.unread()
      if (!signedOut) return
      tipNumber.keepOnly(null)
      tipOffers.keepOnly(null)
      return
    }
    tipNumber.keepOnly(pair)
    tipOffers.keepOnly(pair)
    ruleOf(pair).accepted(session?.recentRequestIds ?? [])
    tipNumber.took(pair, revision)
  }, [pair, recent, revision, signedOut]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {articleIds.map((articleId) => (
        <TipContextWatch
          key={articleId}
          articleId={articleId as Id<'articles'>}
          // Public facts about the article (registered, split, the
          // caller's own): asked for signed in or out, once auth is known.
          enabled={!isLoading}
          onValue={(value) =>
            setContexts((all) =>
              all[articleId] === value ? all : { ...all, [articleId]: value }
            )
          }
        />
      ))}
      {watches.writer > 0 ? <WriterWatch now={now} live={live} /> : null}
      {watches.earnings > 0 ? (
        <EarningsWatch now={now} online={online} live={live} />
      ) : null}
    </>
  )
}

function unavailableOf(
  balance: BalanceView,
  context: { tippable: boolean; reason: string | null } | undefined
): UnavailableReason | null {
  // The article first: one that cannot take a tip (not registered on
  // chain, split, or the reader's own) says so before anything about the
  // reader, so no tip is offered that the server would refuse.
  if (context && !context.tippable)
    return context.reason === 'own-article' ? 'own-article' : 'not-tippable'
  return balanceStop(balance)
}
