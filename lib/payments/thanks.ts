import { firstName } from '@/system/money/firstName'

/**
 * A writer's one-tap thanks for a tip, as the server answers it
 * (`convex/thanks.ts`): per receipt, only to its writer or its reader.
 * Neither side is named to the other beyond what it already sees: the
 * writer learns nothing of the reader here.
 */
export type Thanks = {
  thanked: boolean
  /** For the reader, once thanked: the writer's public name. Else null. */
  writerName: string | null
}

export type ThanksView = {
  /** The receipt's thanks; null while not known, and for a receipt the
   * server left out of its answer. */
  of(receiptId: string): Thanks | null
  /** Everything asked about has answered, or will not. */
  settled: boolean
}

/** Not known yet whose thanks these are. */
export const THANKS_UNKNOWN: ThanksView = { of: () => null, settled: false }

/** Where no thanks can be read: nothing is known, nothing is waited for. */
export const NO_THANKS: ThanksView = { of: () => null, settled: true }

/**
 * The writer as "Tomás thanked you" names them: the first name by the rule
 * every tip's words use; "The writer" for no name or one over 20 letters.
 */
export function thankerName(writerName: string | null): string {
  const name = firstName(writerName ?? '')
  return name === 'the writer' ? 'The writer' : name
}

/** Who thanked the reader for a tip, as the words name them; null for no
 * thanks, or not known. */
export function thankedBy(
  view: Pick<ThanksView, 'of'>,
  receiptId: string
): string | null {
  const thanks = view.of(receiptId)
  return thanks?.thanked ? thankerName(thanks.writerName) : null
}

/** At most this many receipts in one question, as the server allows. */
export const THANKS_READ_LIMIT = 50

type Answer = Thanks & { receiptId: string }

/** The receipts of one question each. */
export function thanksQuestions(receiptIds: readonly string[]): string[][] {
  const questions: string[][] = []
  for (let at = 0; at < receiptIds.length; at += THANKS_READ_LIMIT)
    questions.push(receiptIds.slice(at, at + THANKS_READ_LIMIT))
  return questions
}

/** What the server last said of a receipt: its thanks, or null when its
 * answer left the receipt out. */
type Told = {
  thanks: Thanks | null
  /** Which answer said so: a later one has a higher number. */
  turn: number
}

/** The order the answers came in, by the answer itself: two lists can draw
 * an older and a newer one, and commit in either order. */
const turns = new WeakMap<object, number>()
let lastTurn = 0
function turnOf(answer: readonly Answer[]): number {
  const turn = turns.get(answer) ?? ++lastTurn
  turns.set(answer, turn)
  return turn
}

/**
 * What is known of each receipt now. A question with no answer (a longer
 * list asks a new question; a read failed) keeps what was last known, so a
 * row never loses its words while the next page loads. An answer wins: a
 * receipt it leaves out has no thanks to show.
 */
export function thanksViewOf(
  questions: readonly string[][],
  answers: readonly (readonly Answer[] | Error | undefined)[],
  last: ReadonlyMap<string, Told>
): ThanksView & ThanksTold {
  const known = new Map<string, Told | undefined>()
  const told = new Map<string, Told>()
  let settled = true
  questions.forEach((receiptIds, index) => {
    const answer = answers[index]
    if (Array.isArray(answer)) {
      const turn = turnOf(answer)
      for (const id of receiptIds) told.set(id, { thanks: null, turn })
      for (const { receiptId, thanked, writerName } of answer as Answer[])
        told.set(receiptId, { thanks: { thanked, writerName }, turn })
      return
    }
    if (answer === undefined && !receiptIds.every((id) => last.has(id)))
      settled = false
    for (const id of receiptIds) known.set(id, last.get(id))
  })
  return {
    of: (id) => (told.get(id) ?? known.get(id))?.thanks ?? null,
    settled,
    told,
  }
}

/** What this view's own answers said, and nothing it only remembered. */
type ThanksTold = { told: ReadonlyMap<string, Told> }

/**
 * What the server last said on this page, per account, so a list or a
 * receipt that opens again, or asks for one more page, shows its thanks at
 * once, and waits for nothing already answered. Only answers are kept, and
 * the latest one wins.
 */
const remembered = new Map<string, Map<string, Told>>()
const NOTHING: ReadonlyMap<string, Told> = new Map()

export const lastThanks = (account: string): ReadonlyMap<string, Told> =>
  remembered.get(account) ?? NOTHING

export function rememberThanks(account: string, { told }: ThanksTold) {
  const own = remembered.get(account) ?? new Map<string, Told>()
  remembered.set(account, own)
  for (const [id, now] of told)
    if (now.turn >= (own.get(id)?.turn ?? 0)) own.set(id, now)
}
