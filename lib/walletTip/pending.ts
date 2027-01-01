/**
 * The one wallet tip this tab has started and not yet seen to an end, kept
 * in the tab's session storage so it survives the trip to the wallet, a
 * slow index and a reload of the tab. One slot per tab: a tab reconciles
 * its open wallet tip before it starts another. Another tab of the same
 * browser has its own slot and key, so it is never held by this tab's tip.
 * It holds the observer key, the only credential that reads the tip's
 * receipt, and whose tip it is; nothing else of the reader.
 *
 * A tip that nobody heard the end of leaves a note in the same slot
 * (`leaveUnconfirmed`) once its time is over, or once the server has no row for
 * a tip that was sent: that there was one, and whose. A page from before the
 * note reads it as an empty slot. Once its reader has left (`settleReader`), a
 * tip leaves none.
 *
 * No wallet code, so the tip bar can read it without loading any.
 */
import { WALLET_TIP_KEY } from '../payments/storedTips'

export const PENDING_KEY = WALLET_TIP_KEY
/** This tab's observer key: one for all the tab's wallet tips. */
export const OBSERVER_KEY_KEY = 'quilltip.walletTip.key.v1'

/**
 * After a kept tip's `maxTime` (Unix seconds, on the server's clock) no
 * ledger can take it any more. With no hash seen, this tab lets it go a
 * minute later; with a hash, after the server has had time to find it.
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
  /** The tip's `maxTime` (Unix seconds, server clock), once prepared. */
  maxTime: number | null
  /**
   * The server's clock less this browser's (ms), measured when the server
   * prepared the tip: `maxTime` is compared with server time, never with
   * the browser's own clock.
   */
  clockOffsetMs: number
  line: PendingLine | null
  amountCents: number
  startedAt: number
  /** The account it was pressed under, null for nobody signed in, `LEFT` once
   * they are not here any more. Absent on a tip kept before this was kept: it
   * can be anybody's, and is read as `LEFT`. */
  reader?: string | null
}

/** The same, as this tab reads it. */
export type KeptWalletTip = PendingWalletTip & { reader: string | null }

/**
 * The reader of a tip whose own one is not here any more: no account has this
 * id, so nobody is told how it ends, also not the same person once they are
 * back. The tip stays, to be checked, and holds the tab as before.
 */
export const LEFT = ''

/** What is left of a tip that is over with its end not known: nothing of the
 * tip itself. */
export type UnconfirmedNote = { unconfirmed: true; reader: string | null }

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

/** This tab's session storage, or null where it cannot be used. */
export function tabStore(): Store | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

export function readPending(
  store: Store | null = tabStore()
): KeptWalletTip | null {
  try {
    const raw = store?.getItem(PENDING_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as unknown
    if (!isPending(value)) return null
    return {
      ...value,
      txHash: value.txHash ?? null,
      maxTime: typeof value.maxTime === 'number' ? value.maxTime : null,
      clockOffsetMs:
        typeof value.clockOffsetMs === 'number' &&
        Number.isFinite(value.clockOffsetMs)
          ? value.clockOffsetMs
          : 0,
      line: value.line ?? null,
      reader:
        value.reader === null || typeof value.reader === 'string'
          ? value.reader
          : LEFT,
    }
  } catch {
    return null
  }
}

export function writePending(
  pending: PendingWalletTip,
  store: Store | null = tabStore()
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
  store: Store | null = tabStore()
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

/** The note of a tip that was never confirmed, or null. */
export function readUnconfirmed(
  store: Store | null = tabStore()
): UnconfirmedNote | null {
  try {
    const value = JSON.parse(store?.getItem(PENDING_KEY) ?? 'null') as {
      unconfirmed?: unknown
      reader?: unknown
    } | null
    return value?.unconfirmed === true &&
      (value.reader === null || typeof value.reader === 'string')
      ? { unconfirmed: true, reader: value.reader }
      : null
  } catch {
    return null
  }
}

/**
 * The tip is over and nobody heard how it ended: the note takes its place, for
 * the reader the slot names now, and none for one who has left. Only this
 * tip's: never in the place of a newer one, or of an emptied slot. Where the
 * note cannot be kept, the tip goes all the same.
 */
export function leaveUnconfirmed(
  pending: Pick<PendingWalletTip, 'requestId'>,
  store: Store | null = tabStore()
): void {
  const kept = readPending(store)
  if (kept?.requestId !== pending.requestId) return
  const note: UnconfirmedNote = { unconfirmed: true, reader: kept.reader }
  try {
    store?.removeItem(PENDING_KEY)
    if (note.reader !== LEFT) store?.setItem(PENDING_KEY, JSON.stringify(note))
  } catch {
    // Full or blocked storage: the page says it for as long as it is open.
  }
  listeners.forEach((listener) => listener())
}

/**
 * How the tip ended is known: it leaves the slot. So does a note there, for a
 * page can have left it of this same tip a moment before (its time ran out, or
 * an older copy of the server's database had no row for it).
 */
export function clearKnown(
  requestId: string,
  store: Store | null = tabStore()
): void {
  if (!readUnconfirmed(store)) return clearPending(requestId, store)
  try {
    store?.removeItem(PENDING_KEY)
  } catch {
    // Nothing to do.
  }
  listeners.forEach((listener) => listener())
}

/** A prepared tip that can be let go: it may have been sent all the same. */
export const isOver = (pending: PendingWalletTip | null, now: number) =>
  !!pending?.submissionId && !holdsBrowser(pending, now)

/** The reader has read it, or it is not theirs: the note goes, and so does a
 * tip whose time is over and that no page has made a note of. */
export function clearUnconfirmed(
  now: number = Date.now(),
  store: Store | null = tabStore()
): void {
  if (!readUnconfirmed(store) && !isOver(readPending(store), now)) return
  try {
    store?.removeItem(PENDING_KEY)
  } catch {
    // Nothing to do.
  }
  listeners.forEach((listener) => listener())
}

/**
 * Who is here now, once the page knows it: a tip of anybody else is nobody's
 * from now on (`LEFT`), and a note of anybody else goes for good. Not while
 * the page is still finding out: then nothing here changes. Where the tab can
 * write nothing, the tip stays as it is, and holds the tab.
 */
export function settleReader(
  here: string | null,
  store: Store | null = tabStore()
): void {
  const kept = readPending(store)
  if (kept && kept.reader !== here && kept.reader !== LEFT)
    writePending({ ...kept, reader: LEFT }, store)
  const note = readUnconfirmed(store)
  if (note && note.reader !== here) clearUnconfirmed(undefined, store)
}

/** The same, and a tip whose time is over becomes its note. */
export function settleUnconfirmed(
  here: string | null,
  now: number = Date.now(),
  store: Store | null = tabStore()
): void {
  settleReader(here, store)
  const kept = readPending(store)
  if (kept && isOver(kept, now)) leaveUnconfirmed(kept, store)
}

/** A sign-out: nobody hears of anything from before it. */
export const forgetReader = () => settleUnconfirmed(LEFT)

/** For `useSyncExternalStore`: this tab's writes. */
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
export function pendingSnapshot(store: Store | null = tabStore()): string {
  try {
    return store?.getItem(PENDING_KEY) ?? ''
  } catch {
    return ''
  }
}

/**
 * When this tab lets a kept tip go, on this browser's clock (ms), whatever
 * the server says: the server's `maxTime` moved by the measured offset.
 */
export function releaseAt(pending: PendingWalletTip): number {
  const end =
    pending.maxTime !== null
      ? pending.maxTime * 1000 - pending.clockOffsetMs
      : pending.startedAt + LEGACY_WINDOW_MS
  return (
    end +
    (pending.txHash
      ? RELEASE_SENT_AFTER_MAX_TIME_MS
      : RELEASE_UNSENT_AFTER_MAX_TIME_MS)
  )
}

/**
 * True while a kept tip still holds this tab: prepared, and not past the
 * time it can be let go.
 */
export function holdsBrowser(
  pending: PendingWalletTip | null,
  now: number
): pending is PendingWalletTip & { submissionId: string } {
  return !!pending?.submissionId && now < releaseAt(pending)
}

/**
 * This tab's observer key, made once by `fresh` and kept for the tab. Only
 * this tab holds it; the server keeps its SHA-256 and limits prepares per
 * key, so no one else can use up this tab's budget, and tips from other
 * tabs are not linked to it.
 */
export function tabObserverKey(
  fresh: () => string,
  store: Store | null = tabStore()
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
