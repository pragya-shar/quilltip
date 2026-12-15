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
    return { ...value, txHash: value.txHash ?? null, line: value.line ?? null }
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
