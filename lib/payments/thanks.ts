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

/**
 * What is known of each receipt now. A question with no answer (a longer
 * list asks a new question; a read failed) keeps what was last known, so a
 * row never loses its words while the next page loads. An answer wins: a
 * receipt it leaves out is not known.
 */
export function thanksViewOf(
  questions: readonly string[][],
  answers: readonly (readonly Answer[] | Error | undefined)[],
  last: ReadonlyMap<string, Thanks>
): ThanksView & { known: Map<string, Thanks> } {
  const known = new Map<string, Thanks>()
  let settled = true
  questions.forEach((receiptIds, index) => {
    const answer = answers[index]
    if (Array.isArray(answer)) {
      for (const { receiptId, thanked, writerName } of answer as Answer[])
        known.set(receiptId, { thanked, writerName })
      return
    }
    if (answer === undefined && !receiptIds.every((id) => last.has(id)))
      settled = false
    for (const id of receiptIds) {
      const before = last.get(id)
      if (before) known.set(id, before)
    }
  })
  return { of: (id) => known.get(id) ?? null, settled, known }
}

/**
 * What this page last knew, so a list that opens again, or asks for one
 * more page, shows its thanks at once. Receipt ids are private to their two
 * sides, and an answer always replaces what is here.
 */
export const lastThanks = new Map<string, Thanks>()

export function rememberThanks(view: { known: ReadonlyMap<string, Thanks> }) {
  for (const [id, thanks] of view.known) lastThanks.set(id, thanks)
}
