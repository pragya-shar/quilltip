/**
 * The requests this browser sent that register its quick-tips key, noted
 * per reader beside the key (localStorage), so three rules hold whether or
 * not a sheet is open:
 *
 * - A key with no key id counts for the device's state only while a request
 *   that registers it was sent and can still be confirmed. A key prepared
 *   for a review the reader never sent counts as nothing: the device reads
 *   as it did before the review.
 * - A key once sent is never offered again for a new request: if the
 *   network registered it while the server's list lags, a second request
 *   would give one key two approvals.
 * - Once a sent key is bound to its id, this browser's older keys for the
 *   reader are retired (stopped in Quilltip, deleted here), so one browser
 *   never holds two live approvals.
 *
 * Sign-out deletes these notes with the keys (`forgetKeys.ts`).
 */

export type SentKeyRequest = {
  /** The device key the request registers, hex, lower case. */
  publicKey: string
  /** The transaction hash, hex. */
  hash: string
  /** Unix seconds: the request's time bound on the network. */
  maxTime: number
  /**
   * Noted before the wallet signs, and not sent yet: it counts only while
   * the page that holds its key is open (`keyReservation.ts`), and never
   * for the device's own state. Promoted at the send (`promoteSentKey`).
   */
  approving?: boolean
}

/** After its time bound, how long a sent key may wait for the server's list. */
export const CONFIRM_GRACE_MS = 10 * 60_000

export const SENT_KEYS_PREFIX = 'quilltip-tab-sent-keys:'

const noteKey = (tab: string, reader: string) =>
  `${SENT_KEYS_PREFIX}${tab}|${reader}`

function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function isRequest(value: unknown): value is SentKeyRequest {
  const v = value as Partial<SentKeyRequest> | null
  return (
    !!v &&
    typeof v.publicKey === 'string' &&
    typeof v.hash === 'string' &&
    Number.isInteger(v.maxTime) &&
    (v.approving === undefined || typeof v.approving === 'boolean')
  )
}

export function sentKeyRequests(
  tab: string,
  reader: string,
  storage: Storage | null = safeLocalStorage()
): SentKeyRequest[] {
  try {
    const raw = storage?.getItem(noteKey(tab, reader))
    const list = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(list) ? list.filter(isRequest) : []
  } catch {
    return []
  }
}

/** Writes the list; false when this browser keeps no notes. */
function write(
  tab: string,
  reader: string,
  list: SentKeyRequest[],
  storage: Storage | null
): boolean {
  if (!storage) return false
  try {
    // No cap: a note goes only when its key is bound or its request failed,
    // and a dropped note would leave a sent key looking never sent.
    if (list.length === 0) storage.removeItem(noteKey(tab, reader))
    else storage.setItem(noteKey(tab, reader), JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

/**
 * Noted before the request is sent, so a closed page still knows it. False
 * when the note could not be kept: such a browser cannot keep quick tips,
 * since nothing would stop it sending one key twice. False too when this
 * key is noted already under another request: the earlier note is kept,
 * and this request must not be sent.
 */
export function noteSentKey(
  tab: string,
  reader: string,
  request: SentKeyRequest,
  storage: Storage | null = safeLocalStorage()
): boolean {
  const publicKey = request.publicKey.toLowerCase()
  const notes = sentKeyRequests(tab, reader, storage)
  const same = notes.find((r) => r.publicKey === publicKey)
  if (same) return same.hash === request.hash
  return write(tab, reader, [...notes, { ...request, publicKey }], storage)
}

/**
 * The request is being sent: its note counts from now on, whatever page
 * holds its key. False when it could not be written.
 */
export function promoteSentKey(
  tab: string,
  reader: string,
  publicKey: string,
  storage: Storage | null = safeLocalStorage()
): boolean {
  const key = publicKey.toLowerCase()
  const notes = sentKeyRequests(tab, reader, storage)
  if (!notes.some((r) => r.publicKey === key)) return false
  return write(
    tab,
    reader,
    notes.map((r) =>
      r.publicKey === key ? { ...r, approving: undefined } : r
    ),
    storage
  )
}

/** The request is over: refused by the network, or its key is bound. */
export function clearSentKey(
  tab: string,
  reader: string,
  publicKey: string,
  storage: Storage | null = safeLocalStorage()
): void {
  const key = publicKey.toLowerCase()
  write(
    tab,
    reader,
    sentKeyRequests(tab, reader, storage).filter((r) => r.publicKey !== key),
    storage
  )
}

/**
 * The request with this transaction hash failed on the network, so it
 * never registered its key: its note goes, for whichever reader sent it
 * from this browser. Only a failure: a poll that did not see the request
 * by its time bound does not know it was not applied.
 */
export function clearSentHash(
  tab: string,
  hash: string,
  storage: Storage | null = safeLocalStorage()
): void {
  if (!storage) return
  const prefix = `${SENT_KEYS_PREFIX}${tab}|`
  try {
    const names: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i)
      if (name?.startsWith(prefix)) names.push(name)
    }
    for (const name of names) {
      const reader = name.slice(prefix.length)
      write(
        tab,
        reader,
        sentKeyRequests(tab, reader, storage).filter((r) => r.hash !== hash),
        storage
      )
    }
  } catch {
    // A convenience only.
  }
}

/** A sent request that can still be confirmed, or listed by the server. */
export function stillConfirming(request: SentKeyRequest, now: number): boolean {
  return now <= request.maxTime * 1000 + CONFIRM_GRACE_MS
}

type HeldKey = { publicKey: string; keyIds: number[] }

/**
 * This browser's keys that count for the device's state: every bound key,
 * and an unbound key only while a request that registers it is confirming.
 */
export function keysThatCount<K extends HeldKey>(
  held: K[],
  sent: SentKeyRequest[],
  now: number
): K[] {
  return held.filter(
    (k) =>
      k.keyIds.length > 0 ||
      sent.some(
        (r) =>
          !r.approving &&
          r.publicKey === k.publicKey.toLowerCase() &&
          stillConfirming(r, now)
      )
  )
}

/** Keys a request was sent for: never reused for another request. */
export function sentPublicKeys(sent: SentKeyRequest[]): Set<string> {
  return new Set(sent.map((r) => r.publicKey))
}

/**
 * Once a sent key is bound: the newest bound one is kept, and this
 * browser's other keys for the reader are to be retired, except a key
 * still confirming for a later request. `done` lists the sent requests
 * that are over (every bound one), to clear. Null while none is bound.
 */
export function retirementDue<K extends HeldKey>(
  held: K[],
  sent: SentKeyRequest[],
  now: number
): { keep: string; retire: K[]; done: string[] } | null {
  const isBound = (publicKey: string) =>
    held.some(
      (k) => k.publicKey.toLowerCase() === publicKey && k.keyIds.length > 0
    )
  // Noted in the order sent: the last bound one is the newest approval.
  const bound = sent.filter((r) => isBound(r.publicKey))
  const newest = bound.at(-1)
  if (!newest) return null
  const confirming = new Set(
    sent
      .filter((r) => !isBound(r.publicKey) && stillConfirming(r, now))
      .map((r) => r.publicKey)
  )
  return {
    keep: newest.publicKey,
    retire: held.filter((k) => {
      const key = k.publicKey.toLowerCase()
      return key !== newest.publicKey && !confirming.has(key)
    }),
    done: bound.map((r) => r.publicKey),
  }
}
