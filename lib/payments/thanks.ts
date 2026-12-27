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
  /** For the reader, once thanked: when it was said. Null else, and absent
   * from a server that does not say. */
  thankedAt?: number | null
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

/** What answers said of each receipt: its thanks, or null when the answer
 * left the receipt out. */
type Told = ReadonlyMap<string, Thanks | null>

/**
 * What is known of each receipt now. A question that has answered is shown
 * as it answered: a receipt it leaves out has no thanks to show. One with no
 * answer (a longer list asks a new question; a read failed) shows what was
 * last known, so a row does not lose its words. A failed one is not waited
 * for.
 */
export function thanksViewOf(
  questions: readonly string[][],
  answers: readonly (readonly Answer[] | Error | undefined)[],
  last: Told
): ThanksView & ThanksTold {
  const known = new Map<string, Thanks | null>()
  const told = new Map<string, Thanks | null>()
  let settled = true
  questions.forEach((receiptIds, index) => {
    const answer = answers[index]
    if (Array.isArray(answer)) {
      for (const id of receiptIds) told.set(id, null)
      for (const {
        receiptId,
        thanked,
        writerName,
        thankedAt,
      } of answer as Answer[])
        told.set(receiptId, {
          thanked,
          writerName,
          ...(thankedAt === undefined ? {} : { thankedAt }),
        })
    } else {
      if (answer === undefined && !receiptIds.every((id) => last.has(id)))
        settled = false
      for (const id of receiptIds) known.set(id, last.get(id) ?? null)
    }
  })
  return { of: (id) => told.get(id) ?? known.get(id) ?? null, settled, told }
}

/** What this view's own answers said, and nothing it only remembered. */
type ThanksTold = { told: Told }

/**
 * What answers last said on this page, per account, so a list or a receipt
 * that opens again, or asks for one more page, shows its thanks at once, and
 * waits for nothing already answered. It only fills a question that has no
 * answer: two questions' answers have no order to compare them by.
 */
const remembered = new Map<string, Map<string, Thanks | null>>()
const NOTHING: Told = new Map()

export const lastThanks = (account: string): Told =>
  remembered.get(account) ?? NOTHING

export function rememberThanks(account: string, { told }: ThanksTold) {
  const own = remembered.get(account) ?? new Map<string, Thanks | null>()
  remembered.set(account, own)
  for (const [id, thanks] of told) own.set(id, thanks)
}
