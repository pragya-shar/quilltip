/**
 * Zero-import leaf module for recording a sign-out press turn without pulling
 * the full sign-in turn allocator, storage lock helper, or moved error classes
 * into `/you`'s first-load JavaScript bundle.
 *
 * `lib/auth/pressTurn.ts` re-exports all of these so existing callers and
 * tests keep their imports unchanged.
 */

export const PRESS_SEQ_KEY = 'quilltip:auth-press-seq'
export const SETTLED_TURN_KEY = 'quilltip:auth-settled-seq'

export type TurnOrder = {
  readonly seq: number
  readonly id: string
}

export type SettledKind = 'in' | 'out'

export type SettledTurn = TurnOrder & {
  readonly kind: SettledKind
  /** Session id written by this settled `'in'` step, or null (`'out'` or legacy record). */
  readonly sessionId: string | null
}

export type SignOutTurnStorage = Pick<Storage, 'getItem' | 'setItem'> &
  Partial<Pick<Storage, 'length' | 'key'>>
type ReadStorage = Pick<Storage, 'getItem'>

const SETTLED_PATTERN = /^([1-9]\d*):([0-9a-f]{16}):(in|out)(?::([^\s:]+))?$/

export function parseSeq(raw: string | null): number {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return 0
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

export function randomTurnId(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function formatSettledTurn(turn: SettledTurn): string {
  if (turn.kind === 'in' && turn.sessionId)
    return `${turn.seq}:${turn.id}:in:${turn.sessionId}`
  return `${turn.seq}:${turn.id}:${turn.kind}`
}

export function parseSettledTurn(raw: string | null): SettledTurn | null {
  if (!raw) return null
  const match = SETTLED_PATTERN.exec(raw)
  if (!match) return null
  const seq = Number(match[1])
  const id = match[2]
  if (!Number.isSafeInteger(seq) || seq <= 0 || !id) return null
  const kind = match[3] as SettledKind
  return {
    seq,
    id,
    kind,
    sessionId: kind === 'in' && match[4] ? match[4] : null,
  }
}

export function readSettledTurn(store: ReadStorage | null): SettledTurn | null {
  if (!store) return null
  try {
    return parseSettledTurn(store.getItem(SETTLED_TURN_KEY))
  } catch {
    return null
  }
}

let localSignOutListener: ((turn: SettledTurn) => void) | null = null

/** Registers a page-level observer notified when this tab records a sign-out
 * turn so `accountMove.ts` can defend `:out` against a lagged overwrite. */
export function setLocalSignOutListener(
  listener: ((turn: SettledTurn) => void) | null
): void {
  localSignOutListener = listener
}

/**
 * Called synchronously at a sign-out press before any `await`: allocates a
 * fresh turn and settles it immediately as `'out'`, so any earlier in-flight
 * sign-in in another tab sees the sign-out and drops its answer. Never clears
 * `SETTLED_TURN_KEY` and never throws.
 */
export function recordSignOutTurn(
  store: SignOutTurnStorage | null
): SettledTurn | null {
  if (!store) return null
  try {
    const pressSeq = parseSeq(store.getItem(PRESS_SEQ_KEY))
    const settledSeq = readSettledTurn(store)?.seq ?? 0
    const nextSeq = Math.max(pressSeq, settledSeq, 0) + 1
    store.setItem(PRESS_SEQ_KEY, String(nextSeq))
    const settled: SettledTurn = {
      seq: nextSeq,
      id: randomTurnId(),
      kind: 'out',
      sessionId: null,
    }
    store.setItem(SETTLED_TURN_KEY, formatSettledTurn(settled))
    localSignOutListener?.(settled)
    return settled
  } catch {
    return null
  }
}
