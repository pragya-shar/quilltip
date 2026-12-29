/**
 * The writer's tips by the words they were given for, from the server's own
 * entries (`activity.tippedWords`). Pure: no clock, no read, no order by
 * money. Every figure is the writer's share, of one asset in one state: no
 * two states and no two assets are ever added together.
 */
import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/convex/_generated/api'
import type { TipTokenCode } from '@/convex/lib/chain/tokens'
import { formatExactAmount } from '@/lib/tokens/exact'

export type WordsEntry = FunctionReturnType<
  typeof api.activity.tippedWords
>['page'][number]

/** The tips a list has read so far, newest first. */
export type TippedWordsView = {
  status: 'loading' | 'ready'
  entries: readonly WordsEntry[]
  canLoadMore: boolean
  loadingMore: boolean
  loadMore(): void
}

/** Where a tip's words stand now; undefined while not known, null when it
 * cannot be read. */
export type WordsPlaceView =
  | FunctionReturnType<typeof api.activity.wordsNow>
  | undefined

/**
 * What became of a share. `arrived`: in the writer's earnings, not paid out.
 * `paid`: paid out to the writer. `either`: it arrived, and whether it is
 * still there cannot be said, or it was paid out while the wallet was not
 * this writer's. `coming`: accepted, on its way. `waiting`: the reader's
 * balance was short.
 */
export const FIGURE_KINDS = [
  'arrived',
  'either',
  'paid',
  'coming',
  'waiting',
] as const
export type FigureKind = (typeof FIGURE_KINDS)[number]

export type WordsFigure = {
  kind: FigureKind
  /** The asset; null where its name is not known. */
  token: TipTokenCode | null
  /** Exact, on the 1/10,000-cent grid of the running figures. */
  cents: number
  /** Exact, in base units. */
  units: string
}

/** An exact amount of test money: "0.39 test XLM". */
export const testAmount = ({
  units,
  token,
}: Pick<WordsFigure, 'units' | 'token'>): string =>
  formatExactAmount(units, token).replace(/ (?=(?:XLM|USDC)$)/, ' test ')

type Part = { kind: FigureKind; cents: number; units: bigint }

const GRID = 10_000
const ZERO = BigInt(0)

/** Where one tip's share is now: one part, or two for one paid in part. */
export function partsOf(entry: WordsEntry): Part[] {
  const net = BigInt(entry.baseUnits.net)
  if (entry.state === 'accepted')
    return [{ kind: 'coming', cents: entry.netCents, units: net }]
  const units = BigInt(entry.paidNetUnits)
  const parts: Part[] = []
  if (entry.state === 'on-chain' || entry.paidNetCents > 0 || units > ZERO)
    parts.push({
      kind: entry.out === null ? 'either' : entry.out ? 'paid' : 'arrived',
      cents: entry.paidNetCents,
      units,
    })
  // The rest of one that did not complete is nobody's earnings.
  if (entry.state === 'not-paid' && entry.notPaidReason === 'shortfall')
    parts.push({
      kind: 'waiting',
      cents: entry.unpaidNetCents,
      units: net - units,
    })
  return parts
}

/** The figures of some tips, in one order, and only those that are there. */
export function figuresOf(entries: readonly WordsEntry[]): WordsFigure[] {
  const sums = new Map<
    string,
    Pick<WordsFigure, 'kind' | 'token'> & { grid: number; units: bigint }
  >()
  for (const entry of entries)
    for (const { kind, cents, units } of partsOf(entry)) {
      const { token } = entry.baseUnits
      const key = `${kind} ${token}`
      const sum = sums.get(key) ?? { kind, token, grid: 0, units: ZERO }
      sums.set(key, sum)
      // Summed as whole numbers of the grid, so a sum is exact.
      sum.grid += Math.round(cents * GRID)
      sum.units += units
    }
  return FIGURE_KINDS.flatMap((state) =>
    [...sums.values()]
      .filter(({ kind }) => kind === state)
      .map(({ kind, token, grid, units }) => ({
        kind,
        token,
        cents: grid / GRID,
        units: units.toString(),
      }))
  )
}

export type WordsLine = {
  /** The article, the tipped sentences and the exact words. */
  key: string
  /** What its tips were given for: known words, the whole article, or words
   * that are not known. */
  on: WordsEntry['on']
  /** The words, whole; null where it is not `on` known words. */
  words: string | null
  /** Set where another line of the article has the same words: they were
   * tipped in another place, or in an earlier text. */
  again: boolean
  figures: WordsFigure[]
  /** Newest first. */
  tips: WordsEntry[]
}

export type WordsArticle = {
  id: string
  /** As it was called at its newest tip. */
  title: string
  lines: WordsLine[]
}

/**
 * The tips by article, newest tip first, each article's by the words. With
 * `inOrder`, the lines stand as the words do in the article, and after them
 * the tips with no known words; else the one tipped last comes first.
 */
export function wordsByArticle(
  entries: readonly WordsEntry[],
  { inOrder = false }: { inOrder?: boolean } = {}
): WordsArticle[] {
  const articles = new Map<
    string,
    { title: string; lines: Map<string, WordsEntry[]> }
  >()
  for (const entry of entries) {
    const { id, title } = entry.article
    const article = articles.get(id) ?? { title, lines: new Map() }
    articles.set(id, article)
    // One sentence id can stand for several choices of words in it. Tips for
    // words that are not known are no tips on the whole article.
    const key = JSON.stringify([id, entry.on, entry.line, wordsOf(entry)])
    const line = article.lines.get(key)
    if (line) line.push(entry)
    else article.lines.set(key, [entry])
  }
  return [...articles].map(([id, { title, lines }]) => {
    const seen = new Map<string, number>()
    for (const [first] of lines.values()) {
      const words = wordsOf(first!)
      if (words !== null) seen.set(words, (seen.get(words) ?? 0) + 1)
    }
    const all = [...lines].map(([key, tips]): WordsLine => {
      const words = wordsOf(tips[0]!)
      return {
        key,
        on: tips[0]!.on,
        words,
        again: words !== null && seen.get(words)! > 1,
        figures: figuresOf(tips),
        tips,
      }
    })
    if (inOrder)
      all.sort(
        (a, b) =>
          (a.tips[0]!.start ?? Infinity) - (b.tips[0]!.start ?? Infinity) || 0
      )
    return { id, title, lines: all }
  })
}

/** The words of a tip, whole. */
const wordsOf = (entry: WordsEntry): string | null =>
  entry.passageWhole ?? entry.passage

/**
 * The lines in the order they were first shown, so that a tip which arrives
 * moves nothing under the writer's finger: what is new since comes first,
 * and what an older page brings comes last.
 */
export function inShownOrder<T extends string>(
  shown: readonly T[],
  now: readonly T[]
): T[] {
  const known = new Set(shown)
  const first = now.findIndex((key) => known.has(key))
  if (first === -1) return [...now]
  const there = new Set(now)
  return [
    ...now.slice(0, first),
    ...shown.filter((key) => there.has(key)),
    ...now.slice(first).filter((key) => !known.has(key)),
  ]
}
