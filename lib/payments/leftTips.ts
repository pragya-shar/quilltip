/**
 * First tips this browser asked for and never signed
 * (`scripts/payments/left-tips.test.ts`).
 *
 * A gift ask names its first tip by a request id, and the server may prepare
 * the tip inside that ask. A page that stopped waiting, was loaded again or
 * found no bar for it never signed that prepare, and while it lasts (up to
 * six minutes) the server refuses the same tip under any other id. So the
 * request is kept here, for the session that made it, until this browser
 * sends the tip:
 *
 * - the next press of the same tip, on any control, goes under this same id:
 *   the server answers it with the same prepare, or makes the one it never
 *   made, and never holds two;
 * - the page's read of its recent tips does not hold the button for it.
 *
 * Only an id and what it is for: no key, no voucher. Any control's send takes
 * it off before the tip is signed (`take`).
 */
import { LEFT_TIPS_KEY as KEY } from './storedTips'
import type { Cents, FirstTipRequest, PassageRef, TipTarget } from './types'

/** Past this age nothing the server made for the request is left: a prepare
 * holds its tip for six minutes, and the last ask left minutes after the
 * request was made. */
export const LEFT_LIFE_MS = 15 * 60_000

/** One reader stops a few tips at most: the oldest goes. */
const MOST = 4

type Left = Omit<FirstTipRequest, 'madeAt' | 'prepared'> & {
  /** The session that asked, as the page's store names it: the server gives
   * a prepare to its own session only. */
  session: string
  /** The wall clock when the request was made. */
  at: number
}

/** The steady clock when a request of this page was made. */
const steady = new Map<string, number>()
/** What a browser that refuses to save it still knows on this page. */
let memory: Left[] = []

let version = 0
const listeners = new Set<() => void>()
const changed = () => {
  version += 1
  for (const listener of listeners) listener()
}
/** Another tab wrote the list, or cleared this browser's storage. */
const written = ({ key }: StorageEvent) => {
  if (key === KEY || key === null) changed()
}

const isLeft = (value: unknown): value is Left => {
  const left = value as Left
  return (
    !!left &&
    typeof left.session === 'string' &&
    typeof left.requestId === 'string' &&
    typeof left.articleId === 'string' &&
    typeof left.amountCents === 'number' &&
    typeof left.at === 'number' &&
    (left.highlight === null || typeof left.highlight?.text === 'string')
  )
}

function read(): Left[] {
  let all = memory
  try {
    const raw = globalThis.localStorage.getItem(KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (Array.isArray(parsed)) all = parsed.filter(isLeft)
  } catch {
    // Not readable: this page's own.
  }
  const now = Date.now()
  return all.filter(({ at }) => Math.abs(now - at) < LEFT_LIFE_MS)
}

function write(next: Left[]) {
  memory = next
  try {
    if (next.length) globalThis.localStorage.setItem(KEY, JSON.stringify(next))
    else globalThis.localStorage.removeItem(KEY)
  } catch {
    // This page still knows them.
  }
  changed()
}

/** The fields the server compares a line by. */
const sameLine = (a: PassageRef | null, b: PassageRef | null) =>
  a?.text === b?.text &&
  a?.startOffset === b?.startOffset &&
  a?.endOffset === b?.endOffset

export type LeftChoice = {
  articleId: string
  amountCents: number
  highlight: PassageRef | null
}

export const leftChoiceOf = (target: TipTarget, cents: Cents): LeftChoice => ({
  articleId: target.articleId,
  amountCents: cents,
  highlight: target.kind === 'passage' ? target.passage : null,
})

export const leftTips = {
  /** This session asked for the tip and stopped before it signed it. */
  leave(session: string | null, request: FirstTipRequest) {
    if (!session) return
    const { requestId, articleId, amountCents, highlight, madeAt } = request
    if (madeAt.steady !== null) steady.set(requestId, madeAt.steady)
    write(
      [
        {
          session,
          requestId,
          articleId,
          amountCents,
          highlight,
          at: madeAt.wall,
        },
        ...read().filter((left) => left.requestId !== requestId),
      ].slice(0, MOST)
    )
  },
  /** This session's request for exactly this tip, if one is left. */
  find(session: string | null, choice: LeftChoice): FirstTipRequest | null {
    const left = read().find(
      (each) =>
        each.session === session &&
        each.articleId === choice.articleId &&
        each.amountCents === choice.amountCents &&
        sameLine(each.highlight, choice.highlight)
    )
    if (!left) return null
    const { session: _session, at, ...request } = left
    return {
      ...request,
      madeAt: { steady: steady.get(left.requestId) ?? null, wall: at },
    }
  },
  has: (session: string | null, requestId: string) =>
    read().some(
      (left) => left.session === session && left.requestId === requestId
    ),
  /** The tip is sent under this id from now, or made again. */
  take(requestId: string) {
    const all = read()
    const rest = all.filter((left) => left.requestId !== requestId)
    if (rest.length !== all.length) write(rest)
  },
  /**
   * Only the tips this session asked for stay (null: nobody is here). No
   * other session can press one of the others again, and each of them holds
   * the line it was for.
   */
  keepOnly(session: string | null) {
    const own = read().filter((left) => left.session === session)
    try {
      const raw = globalThis.localStorage.getItem(KEY)
      // Also those too old to be found: they still hold their line.
      if ((raw ?? '[]') === JSON.stringify(own)) return
    } catch {
      // Not readable: this page's own list is still cut.
    }
    write(own)
  },
  /** Sign-out, or another reader here. */
  clear() {
    steady.clear()
    write([])
  },
  subscribe(listener: () => void) {
    if (!listeners.size) window.addEventListener('storage', written)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) window.removeEventListener('storage', written)
    }
  },
  /** A new value for each change, for `useSyncExternalStore`. */
  version: () => version,
}
