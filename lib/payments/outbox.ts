/**
 * The tips this browser has sent and the server has not answered yet, kept
 * in `localStorage` so a reload, a closed tab or a crash in the middle of a
 * send neither loses nor repeats a tip:
 *
 * - An entry is written at the tap, as soon as its page load holds its lock
 *   (lib/payments/publishTip.ts) and before anything reaches the server, with
 *   the tip's `requestId` and the mark of that load (lib/payments/pageLoad.ts).
 *   Only that load sends it. Prepare is idempotent on the id, so sending the
 *   entry again prepares the same tip.
 * - Once signed, the entry keeps the signed `submitTip` argument; the same
 *   load resubmits exactly that, and the server replays the same acceptance.
 * - After a reload the entry is only asked about, by its ids, and closed on
 *   the server when nothing accepted it (lib/payments/leftovers.ts).
 * - The entry is removed when the server lists its `requestId` among the
 *   reader's accepted tips (`balance.session.recentRequestIds`), on a
 *   refusal (nothing was accepted), or on the server's answer that it can no
 *   longer be accepted.
 *
 * An entry is never a record of payment: the screens show it as "Sending"
 * and take every figure from the server once it answers.
 */
import { EARLIER_OUTBOX_KEY, OUTBOX_KEY } from './storedTips'
import type { PassageRef, RequestClocks, TipMeta } from './types'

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

/** One press of a tip (lib/payments/pressRule.ts). As private as the request
 * id: never shown, logged or counted, and only its reader's server hears it. */
export type TipPress = {
  id: string
  /** The number of the reader that the page knew as it went down; null: none. */
  seen: string | null
  /** It was kept, queued behind another tip, or made in the first tip's
   * sheet. */
  waited: boolean
  /** Both clocks as it went down. */
  down: RequestClocks
  /** The presses whose tip it may take over, read once as it was made. */
  names: readonly string[]
  /** The first press of the tip that it goes on with. Missing: this one. */
  first?: string
  /** When the entry's request id was made. */
  madeAt: RequestClocks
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
  /** When its reader pressed, by the wall clock, where the control told it:
   * a press on the bar, one kept for the engine, a first tip's press before
   * its account was there, or a later press on Send. None: `createdAt`. An
   * old press signs nothing (`pressTooOld`). */
  pressedAt?: number
  meta: TipMeta
  /** The share link the reader came from, saved at the press and sent
   * inside the signed submit (never shown, logged or counted here). */
  shareCode?: string
  submit?: SignedSubmit
  /** The press that sends it. Kept with the entry, so that another page load
   * can close the tip in its name. None on an entry of an earlier release. */
  press?: TipPress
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
   * kept unsigned through an account switch away or a change of the linked
   * wallet, or signed here and stopped before it left. */
  waiting?: true
  /** The mark of the page load it was pressed on: only that load sends it.
   * None on an entry of an earlier version, or kept through a sign-out. */
  load?: string
  /** Another load has taken it over, to ask about it and to close it: from
   * then on no page sends it, not even the one it was pressed on. */
  taken?: true
  /** Never stored: as `entryFor` reads it for the page. Pressed on another
   * load, so this page only learns its end. */
  leftover?: true
}

/** One press of a tip: a kept tip that is sent again is another one. */
export const pressOf = (entry: OutboxEntry): string =>
  entry.press?.id ??
  `${entry.originId ?? entry.requestId} ${entry.pressedAt ?? entry.createdAt}`

/** Pressed on the load with this mark, and not taken over since. */
export const pressedOn = (entry: OutboxEntry, mark: string): boolean =>
  entry.load === mark && !entry.taken

/** A signed request that may have left can be replayed by its reader. An
 * unsigned request from an older or unknown session, and any entry marked
 * waiting (a voucher signed here that never left included), needs a fresh
 * press. */
export function waitsForReader(entry: OutboxEntry, pair: string): boolean {
  return entry.waiting === true || (!entry.submit && entry.pressedFor !== pair)
}

/**
 * The entry as this page shows it: one pressed on another load is a leftover,
 * being checked whatever it was marked before; one of this load may wait for
 * its reader's press.
 */
export function entryFor(
  entry: OutboxEntry,
  pair: string,
  mark: string
): OutboxEntry {
  if (!pressedOn(entry, mark)) {
    const { waiting: _waiting, ...rest } = entry
    return { ...rest, leftover: true }
  }
  return waitsForReader(entry, pair) ? { ...entry, waiting: true } : entry
}

/** Every request id a tip has had: its first (`originId`) and its own. */
export function idsOf(entry: OutboxEntry): string[] {
  return [
    ...new Set([
      ...(entry.originId ? [entry.originId] : []),
      ...(entry.pastIds ?? []),
      entry.requestId,
    ]),
  ]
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
const KEY = OUTBOX_KEY
const EARLIER_KEY = EARLIER_OUTBOX_KEY

type Store = Pick<Storage, 'getItem' | 'setItem'>

export type Outbox = {
  list(userId: string): OutboxEntry[]
  /** Sending requires a stored entry. An unsigned draft may be kept in memory. */
  put(entry: OutboxEntry, requireStorage?: boolean): boolean
  /**
   * True only when storage holds the change. A signed submit and its
   * request ID are never changed in memory alone. A tip that is put aside
   * (`waiting`) stays so on this page, also when storage refuses that, until
   * its reader presses again.
   */
  update(requestId: string, patch: Partial<OutboxEntry>): boolean
  /** Says in the entry that no page sends it any more, in the words that the
   * version which wrote it reads. True only when storage holds it. */
  takeOver(requestId: string): boolean
  /** False if a reload could still find the entry. */
  remove(requestId: string): boolean
  /**
   * What a sign-out leaves behind, for every user: entries with no signed
   * submit go (nothing of them left the device); a signed one keeps only
   * what its outcome needs (its ids, amount, target offsets and voucher),
   * not the article title, the writer's name or the line's text.
   */
  leaveAtSignOut(): void
  /**
   * What stays of other people's tips once the page knows who is here
   * (`reader`; null: nobody): every entry, for its own reader's return, but
   * none of its words. No page sends it any more, because nobody can be
   * asked to send a tip that does not say what it is for: the server is
   * asked how it ended, and closes it if it is still open.
   */
  clearOthers(reader: string | null): void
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

/** The entries in a stored text. One that cannot be read holds none, so it
 * never blocks every later tip; an entry past its age is not read. */
export function entriesIn(
  raw: string | null,
  now: number = Date.now()
): OutboxEntry[] {
  let parsed: unknown = []
  try {
    parsed = raw ? JSON.parse(raw) : []
  } catch {
    parsed = []
  }
  return Array.isArray(parsed)
    ? parsed
        .filter(isEntry)
        .filter((e) => now - e.createdAt <= OUTBOX_MAX_AGE_MS)
    : []
}

/**
 * What a tip's outcome needs: its ids, amount, target offsets and voucher.
 * Not the article's title, the writer's name or the line's text. The share
 * code goes too: it says whose link the reader came by. So does the payout
 * address, also of a signed tip: nothing more is signed for it.
 */
function withoutWords(entry: OutboxEntry): OutboxEntry {
  const { shareCode: _code, payTo: _payTo, submit, signBase, ...rest } = entry
  const { shareCode: _signedCode, ...signed } = submit ?? {}
  return {
    ...rest,
    ...(submit ? { submit: signed as SignedSubmit } : {}),
    ...(signBase ? { signBase: { ...signBase, writer: '' } } : {}),
    meta: { articleTitle: '', writerName: '', href: null },
    passage: entry.passage ? { ...entry.passage, text: '' } : null,
  }
}

const hasWords = (entry: OutboxEntry) =>
  !!(
    entry.meta?.articleTitle ||
    entry.meta?.writerName ||
    entry.meta?.href ||
    entry.passage?.text ||
    entry.payTo ||
    entry.signBase?.writer ||
    entry.shareCode ||
    entry.submit?.shareCode
  )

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
  /** What a page that cannot store them still knows, by name. */
  const memory: Record<string, OutboxEntry[]> = { [KEY]: [], [EARLIER_KEY]: [] }
  /**
   * The presses whose tip this page put aside (`waiting`), and whether it had a
   * voucher then. Storage can refuse that one write and take the next, and what
   * it holds is read before `memory`: the tip would go out by itself after all.
   * By press, so that a new one of the same tip is free. Never stored: no other
   * load sends the tip.
   */
  const aside = new Map<string, boolean>()
  const isAside = (entry: OutboxEntry) => {
    const signed = aside.get(pressOf(entry))
    // Signed only since: that voucher may have left, and only the server's
    // answer ends it.
    return signed !== undefined && (signed || !entry.submit)
  }
  const withAside = (entries: OutboxEntry[]) =>
    entries.some((entry) => !entry.waiting && isAside(entry))
      ? entries.map((entry) =>
          isAside(entry) ? { ...entry, waiting: true as const } : entry
        )
      : entries
  let version = 0
  const listeners = new Set<() => void>()

  const storedEntries = (key: string): OutboxEntry[] | null => {
    if (!store) return null
    let raw: string | null
    try {
      raw = store.getItem(key)
    } catch {
      // Storage itself refuses: nothing can be saved durably.
      return null
    }
    // A value that cannot be read: the next write replaces it.
    return entriesIn(raw, clock())
  }
  const read = (key: string) => withAside(storedEntries(key) ?? memory[key]!)
  const change = (
    key: string,
    edit: (entries: OutboxEntry[]) => OutboxEntry[] | null,
    requireStorage = false
  ): boolean => {
    const stored = storedEntries(key)
    if (requireStorage && !stored) return false
    const before = stored ?? memory[key]!
    const edited = edit(before)
    if (!edited) return false
    if (edited === before) return stored !== null
    // A mark that storage refused goes with the next write that it takes.
    const after = withAside(edited)
    let kept = false
    if (stored && store) {
      try {
        store.setItem(key, JSON.stringify(after))
        kept = true
      } catch {
        // The store can be readable even when writes are blocked.
      }
    }
    if (requireStorage && !kept) return false
    memory[key] = after
    version++
    for (const listener of listeners) listener()
    return kept
  }
  /** Where the entry is: an earlier version's, when only that name has it. */
  const placeOf = (requestId: string) => {
    const has = (key: string) =>
      read(key).some((entry) => entry.requestId === requestId)
    return !has(KEY) && has(EARLIER_KEY) ? EARLIER_KEY : KEY
  }
  const patchIn = (
    key: string,
    requestId: string,
    patch: Partial<OutboxEntry>,
    requireStorage: boolean
  ) =>
    change(
      key,
      (entries) => {
        const index = entries.findIndex(
          (entry) => entry.requestId === requestId
        )
        if (index === -1) return null
        const was = entries[index]!
        // Nothing new to write (taken over already, say).
        if (
          (Object.keys(patch) as (keyof OutboxEntry)[]).every(
            (field) => was[field] === patch[field]
          )
        )
          return entries
        const updated = entries.slice()
        updated[index] = { ...was, ...patch }
        return updated
      },
      requireStorage
    )
  const removeFrom = (key: string, requestId: string) =>
    change(
      key,
      (entries) => {
        const remaining = entries.filter((e) => e.requestId !== requestId)
        return remaining.length === entries.length ? entries : remaining
      },
      store !== null
    ) || store === null

  // Entries past their age go from storage too, not only from what is read.
  for (const key of [KEY, EARLIER_KEY])
    try {
      const raw = store?.getItem(key)
      const kept = storedEntries(key)
      if (raw && kept) {
        const parsed: unknown = JSON.parse(raw)
        if (Array.isArray(parsed) && parsed.length !== kept.length)
          store!.setItem(key, JSON.stringify(kept))
      }
    } catch {
      // Unreadable or blocked: the next write replaces it.
    }

  if (typeof window !== 'undefined') {
    // Another tab of this site changed the outbox.
    window.addEventListener('storage', (event) => {
      if (event.key !== KEY && event.key !== EARLIER_KEY) return
      version++
      for (const listener of listeners) listener()
    })
  }

  return {
    list: (userId) => {
      const mine = read(KEY)
      return [
        ...mine,
        // An entry of an earlier version, unless it is here by its id too.
        ...read(EARLIER_KEY).filter(
          ({ requestId }) => !mine.some((e) => e.requestId === requestId)
        ),
      ].filter((e) => e.userId === userId)
    },
    // One entry per request id; putting it again keeps its signed submit. A
    // later press on the same tip signs for itself: the server takes no
    // voucher in the name of a press that has not prepared it.
    put: (entry, requireStorage) =>
      change(
        KEY,
        (entries) => {
          const was = entries.find((e) => e.requestId === entry.requestId)
          const next =
            was?.submit && !entry.submit && was.press?.id === entry.press?.id
              ? { ...entry, submit: was.submit }
              : entry
          return [
            ...entries.filter((e) => e.requestId !== entry.requestId),
            next,
          ]
        },
        requireStorage
      ),
    update: (requestId, patch) => {
      const key = placeOf(requestId)
      const was = read(key).find((entry) => entry.requestId === requestId)
      if (was && patch.waiting) aside.set(pressOf(was), !!was.submit)
      return patchIn(
        key,
        requestId,
        patch,
        Boolean(patch.submit || patch.requestId)
      )
    },
    takeOver: (requestId) =>
      placeOf(requestId) === KEY
        ? patchIn(KEY, requestId, { taken: true }, true)
        : // What an earlier version reads: it never sends a waiting tip.
          patchIn(EARLIER_KEY, requestId, { waiting: true }, true),
    remove: (requestId) => {
      const here = removeFrom(KEY, requestId)
      return removeFrom(EARLIER_KEY, requestId) && here
    },
    leaveAtSignOut: () => {
      for (const key of [KEY, EARLIER_KEY])
        change(key, (entries) => {
          if (entries.length === 0) return entries
          return entries
            .filter((e) => e.submit)
            .map((e) => {
              // The load goes too: when its reader is back, the tip is only
              // asked about.
              const { load: _load, ...rest } = withoutWords(e)
              return rest
            })
        })
    },
    clearOthers: (reader) => {
      for (const key of [KEY, EARLIER_KEY]) {
        // Nobody sends it, in the words of the version that wrote it
        // (`takeOver`). The load stays: its lock says when the page that
        // may still have it is done.
        const unsent = key === KEY ? 'taken' : 'waiting'
        change(key, (entries) =>
          entries.some(
            (e) => e.userId !== reader && (hasWords(e) || !e[unsent])
          )
            ? entries.map((e) =>
                e.userId === reader ? e : { ...withoutWords(e), [unsent]: true }
              )
            : entries
        )
      }
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    version: () => version,
  }
}

let shared: Outbox | null = null
/** This page's own outbox, for whoever reads or writes tips on it. */
export const pageOutbox = (): Outbox => (shared ??= createOutbox())
