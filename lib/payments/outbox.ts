/**
 * The tips this browser has sent and the server has not answered yet, kept
 * in `localStorage` so a reload, a closed tab or a crash in the middle of a
 * send neither loses nor repeats a tip:
 *
 * - An entry is written at the tap, before anything reaches the server, with
 *   the tip's `requestId`. Prepare is idempotent on it, so sending the entry
 *   again after a reload prepares the same tip.
 * - Once signed, the entry keeps the signed `submitTip` argument; a resume
 *   resubmits exactly that, and the server replays the same acceptance.
 * - The entry is removed when the server lists its `requestId` among the
 *   reader's accepted tips (`balance.session.recentRequestIds`), or on a
 *   refusal (nothing was accepted), or once it is older than the prepare's
 *   lifetime without an answer (the prepared tip expired; nothing exists).
 *
 * An entry is never a record of payment: the screens show it as "Sending"
 * and take every figure from the server once it answers.
 */
import type { PassageRef, TipMeta } from './types'

export type SignedSubmit = {
  prepareId: string
  receipt: {
    amount: string
    articleId: string
    clientRef: string
    contentHash: string
    cumulativeAfter: string
    highlightId: string | null
    seq: number
  }
  signature: string
  /** The share link the reader came from (`/p/<code>`), if any. */
  shareCode?: string
}

/** The pair state before a press's first signature (lib/payments/tip.ts). */
export type SignBase = {
  keyId: number
  writer: string
  cumulative: string
  /** Server clock, from the prepare reserved before signing. Absent on older devices. */
  expiresAt?: number
}

export type OutboxEntry = {
  requestId: string
  userId: string
  articleId: string
  passage: PassageRef | null
  amountCents: number
  /** Base units at the cached price, for the optimistic balance. */
  estimate: string
  /** The price the press checked (lib/payments/signBounds.ts), and the
   * contract id of the token it is for: the bounds the signer applies. */
  priceUsd?: number
  priceToken?: string
  /** The payout address the article page was rendered with: the only
   * writer this tip may be signed to. */
  payTo?: string
  /** The pair's cumulative before this press's first signature, with its
   * key and writer: no later signature for this press goes above it plus
   * the press's bound. */
  signBase?: SignBase
  createdAt: number
  meta: TipMeta
  /** The share link the reader came from, saved at the press and sent
   * inside the signed submit (never shown, logged or counted here). */
  shareCode?: string
  submit?: SignedSubmit
  /** The tip's first request id, kept when a fresh prepare renames it: the
   * name of its lock across tabs (`tipLockName`). */
  originId?: string
  /** The unsigned prepare to retire if the page died during a rename. */
  replacesRequestId?: string
  /** A first tip under its gift ask's request: a prepare the server made for
   * it before this press can be signed until then, on this device's clock.
   * Later it is made again first (lib/payments/firstTipRequest.ts). */
  freshUntil?: number
  /** Ids between the first and the current one, after more than one fresh
   * prepare: the tip is asked about under all of them. */
  pastIds?: string[]
  /** The user and session in which the reader last pressed Send. */
  pressedFor?: string
  /** Never sent by itself again, only when its reader presses Send on it:
   * kept unsigned through an account switch away, or signed here and
   * stopped before it left. */
  waiting?: true
}

/** A signed request that may have left can be replayed by its reader. An
 * unsigned request from an older or unknown session, and any entry marked
 * waiting (a voucher signed here that never left included), needs a fresh
 * press. */
export function waitsForReader(entry: OutboxEntry, pair: string): boolean {
  return entry.waiting === true || (!entry.submit && entry.pressedFor !== pair)
}

/** Prepared tips expire after 5 minutes on the server; stop just before. */
export const OUTBOX_TTL_MS = 4.5 * 60 * 1000
/**
 * How long a call to the server for a tip may go unanswered: then the tip
 * is not known. Its prepare or submit call is given up (send-queue.ts), and
 * Balance reads a signed tip this old as being checked (views.ts). One
 * number for both, so the tip control and Balance agree. The server
 * answers in a second or two; this is far inside its 5-minute prepare
 * window, so the same voucher can still be accepted.
 */
export const NO_ANSWER_MS = 15_000
/**
 * Past this age an entry goes, for every user on the device, answered or
 * not: a shared device keeps no titles, names, lines or amounts for long.
 * Far beyond any prepare window, so the server's answer has ended it first.
 */
export const OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000
const KEY = 'quilltip-balance-outbox'

type Store = Pick<Storage, 'getItem' | 'setItem'>

export type Outbox = {
  list(userId: string): OutboxEntry[]
  /** Sending requires a stored entry. An unsigned draft may be kept in memory. */
  put(entry: OutboxEntry, requireStorage?: boolean): boolean
  /**
   * True only when storage holds the change. A signed submit and its
   * request ID are never changed in memory alone.
   */
  update(requestId: string, patch: Partial<OutboxEntry>): boolean
  /** False if a reload could still find the entry. */
  remove(requestId: string): boolean
  /**
   * What a sign-out leaves behind, for every user: entries with no signed
   * submit go (nothing of them left the device); a signed one keeps only
   * what its outcome needs (its ids, amount, target offsets and voucher),
   * not the article title, the writer's name or the line's text.
   */
  leaveAtSignOut(): void
  subscribe(listener: () => void): () => void
  /** A stable value per change, for `useSyncExternalStore`. */
  version(): number
}

function isEntry(value: unknown): value is OutboxEntry {
  const e = value as OutboxEntry
  return (
    !!e &&
    typeof e.requestId === 'string' &&
    typeof e.userId === 'string' &&
    typeof e.articleId === 'string' &&
    typeof e.amountCents === 'number' &&
    typeof e.createdAt === 'number'
  )
}

function defaultStore(): Store | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * One outbox per page. Memory keeps the current page responsive when storage
 * is unavailable. A signed tip needs a durable save before submission.
 */
export function createOutbox(
  store: Store | null = defaultStore(),
  /** The clock that ages entries (`OUTBOX_MAX_AGE_MS`); a fixed one in tests. */
  clock: () => number = Date.now
): Outbox {
  let memory: OutboxEntry[] = []
  let version = 0
  const listeners = new Set<() => void>()

  const storedEntries = (): OutboxEntry[] | null => {
    if (!store) return null
    let raw: string | null
    try {
      raw = store.getItem(KEY)
    } catch {
      // Storage itself refuses: nothing can be saved durably.
      return null
    }
    // A value that cannot be read is no entries, so it never blocks every
    // later tip; the next write replaces it.
    let parsed: unknown = []
    try {
      parsed = raw ? JSON.parse(raw) : []
    } catch {
      parsed = []
    }
    const now = clock()
    return Array.isArray(parsed)
      ? parsed
          .filter(isEntry)
          .filter((e) => now - e.createdAt <= OUTBOX_MAX_AGE_MS)
      : []
  }
  const change = (
    edit: (entries: OutboxEntry[]) => OutboxEntry[] | null,
    requireStorage = false
  ): boolean => {
    const stored = storedEntries()
    if (requireStorage && !stored) return false
    const before = stored ?? memory
    const after = edit(before)
    if (!after) return false
    if (after === before) return stored !== null
    let kept = false
    if (stored && store) {
      try {
        store.setItem(KEY, JSON.stringify(after))
        kept = true
      } catch {
        // The store can be readable even when writes are blocked.
      }
    }
    if (requireStorage && !kept) return false
    memory = after
    version++
    for (const listener of listeners) listener()
    return kept
  }

  // Entries past their age go from storage too, not only from what is read.
  try {
    const raw = store?.getItem(KEY)
    const kept = storedEntries()
    if (raw && kept) {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.length !== kept.length)
        store!.setItem(KEY, JSON.stringify(kept))
    }
  } catch {
    // Unreadable or blocked: the next write replaces it.
  }

  if (typeof window !== 'undefined') {
    // Another tab of this site changed the outbox.
    window.addEventListener('storage', (event) => {
      if (event.key !== KEY) return
      version++
      for (const listener of listeners) listener()
    })
  }

  return {
    list: (userId) =>
      (storedEntries() ?? memory).filter((e) => e.userId === userId),
    // One entry per request id; putting it again keeps its signed submit.
    put: (entry, requireStorage) =>
      change((entries) => {
        const was = entries.find((e) => e.requestId === entry.requestId)
        const next =
          was?.submit && !entry.submit
            ? { ...entry, submit: was.submit }
            : entry
        return [...entries.filter((e) => e.requestId !== entry.requestId), next]
      }, requireStorage),
    update: (requestId, patch) =>
      change(
        (entries) => {
          const index = entries.findIndex(
            (entry) => entry.requestId === requestId
          )
          if (index === -1) return null
          const updated = entries.slice()
          updated[index] = { ...entries[index]!, ...patch }
          return updated
        },
        Boolean(patch.submit || patch.requestId)
      ),
    remove: (requestId) => {
      const removed = change((entries) => {
        const remaining = entries.filter((e) => e.requestId !== requestId)
        return remaining.length === entries.length ? entries : remaining
      }, store !== null)
      return removed || store === null
    },
    leaveAtSignOut: () => {
      change((entries) => {
        if (entries.length === 0) return entries
        return entries
          .filter((e) => e.submit)
          .map((e) => {
            // The share code goes too: it says whose link the reader came by.
            // So does the payout address: nothing more is signed for it.
            const { shareCode: _code, payTo: _payTo, ...rest } = e
            const submit = e.submit
              ? (({ shareCode: _c, ...s }) => s)(e.submit)
              : undefined
            return {
              ...rest,
              ...(submit ? { submit } : {}),
              meta: { articleTitle: '', writerName: '', href: null },
              passage: e.passage ? { ...e.passage, text: '' } : null,
            }
          })
      })
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    version: () => version,
  }
}
