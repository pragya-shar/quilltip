/**
 * What a tip button goes on with (`scripts/payments/tip-offers.test.ts`).
 *
 * A press that ends with no tip leaves its button offering the same tip once
 * more. The next press on it is no new tip: it goes on with the one before,
 * under the ids that it had, and names the presses that had it. So the server
 * finds what became of that tip, whoever went on with it in the meantime.
 *
 * The button keeps this itself. The list that all tabs share (`leftTips`) can
 * have lost the entry, and another tab's entry is not what the reader saw
 * here. An offer ends only when its button has said how the tip ended, or when
 * a press on it became a tip.
 *
 * In memory only, for one session of one reader.
 */
import type { LeftChoice } from './leftTips'
import type { RequestClocks } from './types'

/** The server names no more presses, and follows no more ids. */
export const MOST_NAMES = 8
const MOST_IDS = 20
/** Offers of one choice that a waiting press may still have seen. */
const MOST_SEEN = 8

/** One tip, as the next press on its button asks for it. */
export type GoesOn = {
  /** The newest id. */
  requestId: string
  /** The id before it. Nobody knows which of the two has a row. */
  replaces?: string
  /** The presses that may have the row, the newest first. */
  names: readonly string[]
  /** The first press of the tip. */
  first: string
  /** When its newest id was made: no row of that id is older. */
  madeAt: RequestClocks
}

type Offer = GoesOn & {
  /** Every id that this button had for the tip, the newest first. */
  ids: readonly string[]
  /** While the button offered it (the page's own clock). */
  since: number
  until: number | null
}

const keyOf = ({ articleId, amountCents, highlight }: LeftChoice) =>
  JSON.stringify([
    articleId,
    amountCents,
    highlight && [highlight.text, highlight.startOffset, highlight.endOffset],
  ])

let owner: string | null = null
let offers = new Map<string, { choice: LeftChoice; list: Offer[] }>()

const mine = (pair: string | null) =>
  pair !== null && owner === pair ? offers : null

export const tipOffers = {
  /** Only this session's offers stay (null: nobody is here). */
  keepOnly(pair: string | null) {
    if (owner === pair) return
    owner = pair
    offers = new Map()
  },
  /** A press ended with no tip: its button offers that tip again. */
  keep(
    pair: string,
    choice: LeftChoice,
    goesOn: GoesOn,
    at = performance.now()
  ) {
    tipOffers.keepOnly(pair)
    const key = keyOf(choice)
    const { list } = offers.get(key) ?? { list: [] }
    const last = list.at(-1)
    const was = last?.until === null ? last : undefined
    const same = was?.first === goesOn.first ? was : undefined
    const ids = [goesOn.requestId, goesOn.replaces, ...(same?.ids ?? [])]
    const next: Offer = {
      ...goesOn,
      ids: [...new Set(ids.filter((id) => id !== undefined))].slice(
        0,
        MOST_IDS
      ),
      since: at,
      until: null,
    }
    const before = was ? [...list.slice(0, -1), { ...was, until: at }] : list
    offers.set(key, { choice, list: [...before, next].slice(-MOST_SEEN) })
  },
  /** The offer that the button showed as the finger went down. One that ended
   * at or after that moment still counts: the reader had not seen its end. */
  at(
    pair: string | null,
    choice: LeftChoice,
    moment = Infinity
  ): GoesOn | null {
    const list = mine(pair)?.get(keyOf(choice))?.list ?? []
    const offer = list.findLast(
      ({ since, until }) =>
        since < moment && (until === null || until >= moment)
    )
    if (!offer) return null
    const { requestId, replaces, names, first, madeAt } = offer
    return {
      requestId,
      ...(replaces === undefined ? {} : { replaces }),
      names,
      first,
      madeAt,
    }
  },
  /** The button has said how that tip ended, or a press on it is a tip. */
  end(pair: string | null, choice: LeftChoice, at = performance.now()) {
    const all = mine(pair)
    const key = keyOf(choice)
    const last = all?.get(key)?.list.at(-1)
    if (!all || !last || last.until !== null) return
    const { list } = all.get(key)!
    all.set(key, {
      choice,
      list: [...list.slice(0, -1), { ...last, until: at }],
    })
  },
  /**
   * The tips with these ids or first presses were accepted. Each button that
   * still offers one of them says so, and offers it no more. Answers which.
   */
  accepted(
    pair: string | null,
    {
      ids,
      firsts = [],
    }: { ids: readonly string[]; firsts?: readonly string[] },
    at = performance.now()
  ): { choice: LeftChoice; ids: readonly string[]; first: string }[] {
    const told = []
    for (const { choice, list } of mine(pair)?.values() ?? []) {
      const last = list.at(-1)
      if (!last || last.until !== null) continue
      if (
        !firsts.includes(last.first) &&
        !last.ids.some((id) => ids.includes(id))
      )
        continue
      told.push({ choice, ids: last.ids, first: last.first })
    }
    for (const { choice } of told) tipOffers.end(pair, choice, at)
    return told
  },
  /** Every id that a button here still offers: the read of the number is
   * compared with them. */
  ids: (pair: string | null): string[] =>
    [...(mine(pair)?.values() ?? [])].flatMap(({ list }) => {
      const last = list.at(-1)
      return last?.until === null ? last.ids : []
    }),
  /** Sign-out, or another reader here. */
  clear() {
    owner = null
    offers = new Map()
  },
}
