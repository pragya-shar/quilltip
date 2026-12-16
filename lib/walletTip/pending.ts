/**
 * The one wallet tip this browser has started and not yet seen to an end,
 * kept in local storage so it survives the trip to the wallet, a slow index
 * and a reload. One slot: a browser reconciles its open wallet tip before
 * it starts another. It holds the observer key, the only credential that
 * reads the tip's receipt; nothing else of the reader.
 *
 * No dependencies, so the tip bar can read it without loading wallet code.
 */

export const PENDING_KEY = 'quilltip.walletTip.v1'
/** This browser's observer key: one for all its wallet tips. */
export const OBSERVER_KEY_KEY = 'quilltip.walletTip.key.v1'

/**
 * After a kept tip's `maxTime` (Unix seconds) no ledger can take it any
 * more. With no hash seen, this browser lets it go a minute later; with a
 * hash, after the server has had time to find it.
 */
export const RELEASE_UNSENT_AFTER_MAX_TIME_MS = 60_000
export const RELEASE_SENT_AFTER_MAX_TIME_MS = 15 * 60_000
/** A tip kept before `maxTime` was kept: its window, from its start. */
const LEGACY_WINDOW_MS = 5 * 60_000

export type PendingLine = {
  text: string
  startOffset: number
  endOffset: number
}

export type PendingWalletTip = {
  requestId: string
  /** 64 hex digits; the server keeps only its SHA-256. */
  observerKey: string
  articleId: string
  /** Null until the server has prepared it: nothing was signed before. */
  submissionId: string | null
  /** Set once the wallet sent it. */
  txHash: string | null
  /** The tip's `maxTime` (Unix seconds), once prepared. */
  maxTime: number | null
  line: PendingLine | null
  amountCents: number
  startedAt: number
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const listeners = new Set<() => void>()

function isPending(value: unknown): value is PendingWalletTip {
  const v = value as Partial<PendingWalletTip> | null
  return (
    !!v &&
    typeof v.requestId === 'string' &&
    typeof v.observerKey === 'string' &&
    /^[0-9a-f]{64}$/.test(v.observerKey) &&
    typeof v.articleId === 'string' &&
    (v.submissionId === null || typeof v.submissionId === 'string') &&
    typeof v.amountCents === 'number' &&
    typeof v.startedAt === 'number'
  )
}

/** The browser's local storage, or null where it cannot be used. */
export function browserStore(): Store | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

export function readPending(
  store: Store | null = browserStore()
): PendingWalletTip | null {
  try {
    const raw = store?.getItem(PENDING_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as unknown
    if (!isPending(value)) return null
    return {
      ...value,
      txHash: value.txHash ?? null,
      maxTime: typeof value.maxTime === 'number' ? value.maxTime : null,
      line: value.line ?? null,
    }
  } catch {
    return null
  }
}

export function writePending(
  pending: PendingWalletTip,
  store: Store | null = browserStore()
): void {
  try {
    store?.setItem(PENDING_KEY, JSON.stringify(pending))
  } catch {
    // Full or blocked storage: the tip still runs; a reload loses its view.
  }
  listeners.forEach((listener) => listener())
}

export function clearPending(
  requestId: string,
  store: Store | null = browserStore()
): void {
  // Only the tip that ended: never another tab's newer one.
  if (readPending(store)?.requestId !== requestId) return
  try {
    store?.removeItem(PENDING_KEY)
  } catch {
    // Nothing to do.
  }
  listeners.forEach((listener) => listener())
}

/** For `useSyncExternalStore`: this tab's writes and other tabs' ones. */
export function subscribePending(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === PENDING_KEY) listener()
  }
  if (typeof window !== 'undefined')
    window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    if (typeof window !== 'undefined')
      window.removeEventListener('storage', onStorage)
  }
}

/** A stable snapshot for `useSyncExternalStore`: the raw stored text. */
export function pendingSnapshot(store: Store | null = browserStore()): string {
  try {
    return store?.getItem(PENDING_KEY) ?? ''
  } catch {
    return ''
  }
}

/** When this browser lets a kept tip go (ms), whatever the server says. */
export function releaseAt(pending: PendingWalletTip): number {
  const end =
    pending.maxTime !== null
      ? pending.maxTime * 1000
      : pending.startedAt + LEGACY_WINDOW_MS
  return (
    end +
    (pending.txHash
      ? RELEASE_SENT_AFTER_MAX_TIME_MS
      : RELEASE_UNSENT_AFTER_MAX_TIME_MS)
  )
}

/**
 * True while a kept tip still holds this browser: prepared, and not past
 * the time it can be let go.
 */
export function holdsBrowser(
  pending: PendingWalletTip | null,
  now: number
): pending is PendingWalletTip & { submissionId: string } {
  return !!pending?.submissionId && now < releaseAt(pending)
}

/**
 * This browser's observer key, made once by `fresh` and kept. Only this
 * browser holds it; the server keeps its SHA-256 and limits prepares per
 * key, so no one else can use up this browser's budget.
 */
export function browserObserverKey(
  fresh: () => string,
  store: Store | null = browserStore()
): string {
  try {
    const kept = store?.getItem(OBSERVER_KEY_KEY)
    if (kept && /^[0-9a-f]{64}$/.test(kept)) return kept
  } catch {
    // Unreadable storage: a key for this page only.
  }
  const key = fresh()
  try {
    store?.setItem(OBSERVER_KEY_KEY, key)
  } catch {
    // Full or blocked storage: the key lasts this page.
  }
  return key
}
