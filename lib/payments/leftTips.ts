/**
 * Tips this browser asked for and never signed
 * (`scripts/payments/left-tips.test.ts`).
 *
 * A press names its tip by a request id, and the server may prepare the tip
 * under it. A page that stopped waiting, was loaded again or found no bar for
 * it never signed that prepare, and while it lasts (up to six minutes) the
 * server refuses the same tip under any other id. So the request is kept here,
 * for the session that made it, until this browser sends the tip:
 *
 * - the next press of the same tip, on any control, goes under this same id:
 *   the server answers it with the same prepare, or makes the one it never
 *   made, and never holds two;
 * - the page's read of its recent tips does not hold the button for it.
 *
 * Only ids and what they are for: no key, no voucher. Any control's send takes
 * it off before the tip is signed (`take`).
 *
 * An entry says which presses may have the row of its id, and the first press
 * of its tip: by these the server knows that a press goes on with that tip and
 * is no tip of its own. An entry of an earlier release has neither. What a tip
 * was accepted under is marked and stays (`mark`): nothing goes on with it, and
 * no late press writes it back as if it were still open.
 */
import { LEFT_TIPS_KEY as KEY } from './storedTips'
import type {
  Cents,
  FirstTipRequest,
  PassageRef,
  RequestClocks,
  TipTarget,
} from './types'

/** Past this age nothing the server made for the request is left: a prepare
 * holds its tip for six minutes, and the last ask left minutes after the
 * request was made. */
export const LEFT_LIFE_MS = 15 * 60_000

/** One reader stops a few tips at most: what was accepted goes first, then
 * the oldest. */
const MOST = 4
/** No press names more: the oldest go. */
const MOST_NAMES = 8
/** The form of a press's id, and of a request id that stands for one. */
const ID = /^[A-Za-z0-9_-]{1,100}$/

/** What one press leaves for the next one of the same tip. */
type Held = {
  /** The id that `requestId` was a fresh prepare for. Nobody knows which of
   * the two has the row, so the next press brings both. */
  replaces?: string
  /** The presses that may have the row, the newest first: the one that wrote
   * the entry, and then those it named itself. */
  names?: readonly string[]
  /** The first press of this tip. */
  first?: string
}

type Left = Pick<
  FirstTipRequest,
  'requestId' | 'articleId' | 'amountCents' | 'highlight'
> &
  Held & {
    /** The session that asked, as the page's store names it: the server gives
     * a prepare to its own session only. */
    session: string
    /** The wall clock when the request was made. */
    at: number
    /** The wall clock when a later press under the same id ended. */
    last?: number
    /** The wall clock when a page learned that this tip was accepted. */
    acceptedAt?: number
    /** Its press signed it, and nobody can tell whether it was sent
     * (`OUTCOME_LOST` in lib/payments/reconcile.ts). */
    lost?: true
  }

/** What a press leaves here. */
export type LeftRequest = Omit<FirstTipRequest, 'press' | 'prepared'> & Held
/** What the next press goes on with. */
export type LeftTip = LeftRequest & { names: readonly string[]; first: string }

/** The steady clock when a request of this page was made. */
const steady = new Map<string, number>()
/** What a browser that refuses to save it still knows on this page. */
let memory: Left[] = []
/** The ids that this page knows as accepted, with the time it learned it. */
const accepted = new Map<string, number>()
/** The list as this page has seen it, and since when (its own clock): a press
 * goes on with what stood there as its finger went down. */
let looks: { at: number; list: Left[] }[] = []
/** Longer than any press waits for its turn. */
const LOOKS_MS = 120_000

let version = 0
const listeners = new Set<() => void>()
function look() {
  const list = read()
  const at = performance.now()
  const seen = JSON.stringify(looks.at(-1)?.list) === JSON.stringify(list)
  if (seen && looks.length) return
  const old = looks.findLastIndex((each) => each.at < at - LOOKS_MS)
  looks = [...looks.slice(Math.max(old, 0)), { at, list }]
}
const changed = () => {
  look()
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

/** A field that no release wrote so is no reason to lose the entry. */
function clean(left: Left): Left {
  const { replaces, names, first, last, acceptedAt, lost, ...rest } = left
  const isId = (id: unknown): id is string =>
    typeof id === 'string' && ID.test(id)
  const all = Array.isArray(names) ? names.filter(isId) : []
  return {
    ...rest,
    ...(isId(replaces) ? { replaces } : {}),
    ...(all.length ? { names: all.slice(0, MOST_NAMES) } : {}),
    ...(isId(first) ? { first } : {}),
    ...(typeof last === 'number' ? { last } : {}),
    ...(typeof acceptedAt === 'number' ? { acceptedAt } : {}),
    ...(lost === true ? { lost } : {}),
  }
}

const entryOf = (session: string, request: LeftRequest): Left => {
  const { requestId, articleId, amountCents, highlight, madeAt } = request
  const { replaces, names, first } = request
  const at = madeAt.wall
  return clean({
    session,
    requestId,
    articleId,
    amountCents,
    highlight,
    at,
    replaces,
    names,
    first,
  })
}

/** An entry with no first press is of an earlier release: the oldest id that
 * it holds stands for it, or the press that this id names. */
const firstOf = ({ first, replaces, requestId }: Left) =>
  first ?? (replaces ?? requestId).replace(/^none-/, '')

function read(): Left[] {
  let all = memory
  try {
    const raw = globalThis.localStorage.getItem(KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (Array.isArray(parsed)) all = parsed.filter(isLeft).map(clean)
  } catch {
    // Not readable: this page's own.
  }
  return all.filter(isYoung)
}

const isYoung = ({ at, last = at }: Left) =>
  Math.abs(Date.now() - last) < LEFT_LIFE_MS

/** The list with no more than it holds. */
function fit(list: Left[]) {
  const next = [...list]
  while (next.length > MOST) {
    const told = next.findLastIndex((left) => left.acceptedAt !== undefined)
    next.splice(told < 0 ? next.length - 1 : told, 1)
  }
  return next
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

function tipOf(left: Left): LeftTip {
  const { requestId, articleId, amountCents, highlight, replaces } = left
  return {
    requestId,
    articleId,
    amountCents,
    highlight,
    ...(replaces ? { replaces } : {}),
    names: left.names ?? [],
    first: firstOf(left),
    madeAt: { steady: steady.get(requestId) ?? null, wall: left.at },
  }
}

/** What a first tip leaves that its gift ask named and no bar ever took. One of
 * an earlier release names no press. */
export const leftOfFirst = ({
  press,
  ...asked
}: FirstTipRequest): LeftRequest =>
  press
    ? {
        ...asked,
        names: [press.id, ...press.names],
        first: press.first ?? press.id,
      }
    : asked

export const leftTips = {
  /** This session asked for the tip and stopped before it signed it. A press
   * writes it as it ends, before its release is answered. An entry that a later
   * press left under the same id stays as that press wrote it. `lost`: it may
   * have been sent, and nobody can tell. */
  leave(session: string | null, request: LeftRequest, lost?: true) {
    if (!session) return
    const { requestId, madeAt, replaces, names = [], first } = request
    const all = read()
    const was = all.find((left) => left.requestId === requestId)
    const [press] = names
    if (press && (was?.names?.indexOf(press) ?? -1) > 0) return
    if (madeAt.steady !== null) steady.set(requestId, madeAt.steady)
    const told = [requestId, replaces ?? ''].map((id) => accepted.get(id))
    const held = clean({
      ...entryOf(session, request),
      // The older of the two: no row of this id is older than it says.
      at: was ? Math.min(was.at, madeAt.wall) : madeAt.wall,
      replaces: replaces ?? was?.replaces,
      names: [...new Set([...names, ...(was?.names ?? [])])],
      first: was?.first ?? first,
      last: press ? Date.now() : undefined,
      acceptedAt: was?.acceptedAt ?? told.find((at) => at !== undefined),
      lost,
    })
    write(fit([held, ...all.filter((left) => left !== was)]))
  },
  /**
   * This session's request for exactly this tip, if one is left. `down`: when
   * the finger went down. The press goes on with what this page showed then,
   * not with what it has learned since. A press from before this page could
   * read the list has only the wall clock to say whether the tip was known as
   * accepted by then.
   */
  find(
    session: string | null,
    choice: LeftChoice,
    down?: RequestClocks
  ): LeftTip | null {
    look()
    const moment = down ? (down.steady ?? -Infinity) : Infinity
    const seen = looks.findLast((each) => each.at < moment)
    const { list } = seen ?? looks[0]!
    const left = list.find(
      (each) =>
        each.session === session &&
        isYoung(each) &&
        (each.acceptedAt === undefined ||
          (!seen && each.acceptedAt > (down?.wall ?? Infinity))) &&
        each.articleId === choice.articleId &&
        each.amountCents === choice.amountCents &&
        sameLine(each.highlight, choice.highlight)
    )
    return left ? tipOf(left) : null
  },
  /** What this session left under this id, as the newest or as the replaced
   * one, for whoever closes it: under every name and both ids. Null once it was
   * accepted. */
  under(session: string | null, id: string): LeftTip | null {
    const left = read().find(
      (each) =>
        each.session === session &&
        (each.requestId === id || each.replaces === id) &&
        each.acceptedAt === undefined
    )
    return left ? tipOf(left) : null
  },
  /** The request is left, and it was not accepted. */
  has: (session: string | null, requestId: string) =>
    read().some(
      (left) =>
        left.session === session &&
        left.requestId === requestId &&
        left.acceptedAt === undefined
    ),
  /** The entry under this id is still the one that this press wrote, and it was
   * never sent: only then does it speak for that press. An older press can
   * write its entry while a newer one has the same id signed and on its way. A
   * press of an earlier release has no name (undefined), and neither has its
   * entry. */
  isOf: (session: string | null, requestId: string, press?: string) =>
    read().some(
      (left) =>
        left.session === session &&
        left.requestId === requestId &&
        left.acceptedAt === undefined &&
        !left.lost &&
        left.names?.[0] === press
    ),
  /** The tip is sent under this id from now, or made again. What is marked
   * stays. */
  take(requestId: string) {
    const all = read()
    const rest = all.filter(
      (left) => left.requestId !== requestId || left.acceptedAt !== undefined
    )
    if (rest.length !== all.length) write(rest)
  },
  /** The server says that this press's prepare is closed. */
  closed(session: string | null, requestId: string, press?: string) {
    if (leftTips.isOf(session, requestId, press)) leftTips.take(requestId)
  },
  /**
   * This page learned that a tip was accepted: under these ids, with this first
   * press where the page knows it. Every entry of that tip is marked, also one
   * that holds the id as the replaced one. `taken`: the entry that the press
   * which sent it had taken off the list. It comes back with its mark, so that
   * no older press in another tab puts the same id there as if it were still
   * open. Answers the first presses of all that it marked.
   */
  mark(
    ids: readonly string[],
    firsts: readonly string[] = [],
    taken?: { session: string; tip: LeftRequest }
  ): string[] {
    const now = Date.now()
    for (const id of ids) if (!accepted.has(id)) accepted.set(id, now)
    const of = new Set(firsts)
    let all = read()
    if (taken && !all.some((l) => l.requestId === taken.tip.requestId))
      all = [...all, entryOf(taken.session, taken.tip)]
    const count = () => all.filter((l) => l.acceptedAt !== undefined).length
    const before = count()
    for (let had = -1; had !== of.size; ) {
      had = of.size
      all = all.map((left) => {
        const { requestId, replaces, acceptedAt } = left
        const isIt =
          ids.includes(requestId) ||
          (!!replaces && ids.includes(replaces)) ||
          of.has(firstOf(left))
        if (!isIt) return left
        of.add(firstOf(left))
        return acceptedAt === undefined ? { ...left, acceptedAt: now } : left
      })
    }
    if (count() !== before) write(fit(all))
    return [...of]
  },
  /**
   * Only the tips this session asked for stay (null: nobody is here). No
   * other session can press one of the others again, and each of them holds
   * the line it was for.
   */
  keepOnly(session: string | null) {
    const own = read().filter((left) => left.session === session)
    if (own.length === 0) accepted.clear()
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
    accepted.clear()
    looks = []
    write([])
  },
  subscribe(listener: () => void) {
    if (!listeners.size) window.addEventListener('storage', written)
    look()
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) window.removeEventListener('storage', written)
    }
  },
  /** A new value for each change, for `useSyncExternalStore`. */
  version: () => version,
}
