// convex/react for the hooks of the balance suite that read the server
// themselves: thanks (hooks/payments/useThanks.ts) and the supporter number
// (useSupporterNumber.ts). Every answer has the real function's type, and
// every refusal its code. No backend.
import { useEffect, useMemo, useState } from 'react'
import { ConvexError } from 'convex/values'
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

type ForReceipts = typeof api.thanks.forReceipts
type Say = typeof api.thanks.say
type Mine = typeof api.supporters.mine

/** The tips of the signed-in person, as the server holds their receipts. */
export type FixtureReceipt = {
  id: string
  role: 'reader' | 'writer'
  /** The public name of the tip's writer; null when their account is gone. */
  writerName: string | null
  counted: boolean
  /** When its writer thanked it, before this page opened. */
  thankedAt?: number
}

// `?thanks=` (see page.tsx for the list). What is thanked is kept here: one
// per receipt, for ever.
const params = new URLSearchParams(location.search)
const mode = params.get('thanks') ?? 'none'
const receipts = new Map<string, FixtureReceipt>()
const thanked = new Map<string, number>()
/** Receipts the server leaves out of an answer (another person's). */
const left = new Set<string>()
let reading = mode !== 'loading' && mode !== 'held'
// `?receipt=held`: a receipt's own read, of its one tip, has no answer until
// `answerThanksRead()`; the lists' reads have theirs.
let receiptHeld = params.get('receipt') === 'held'
let version = 0
const listeners = new Set<() => void>()
const changed = () => {
  version += 1
  listeners.forEach((listener) => listener())
}

export function holdReceipts(held: readonly FixtureReceipt[]) {
  for (const receipt of held) {
    receipts.set(receipt.id, receipt)
    if (receipt.counted && (mode === 'said' || mode === 'held'))
      thanked.set(receipt.id, 1)
    if (receipt.thankedAt) thanked.set(receipt.id, receipt.thankedAt)
  }
}

const refusal = (code: string) =>
  new ConvexError({ code, message: `[fixture] ${code}` })

function forReceipts({
  receiptIds,
}: FunctionArgs<ForReceipts>): FunctionReturnType<ForReceipts> {
  if (receiptIds.length > 50) throw refusal('TOO_MANY_RECEIPTS')
  if (mode === 'error') throw new Error('[CONVEX] Server Error')
  return [...new Set(receiptIds)].flatMap((id) => {
    const receipt = receipts.get(id)
    if (!receipt || left.has(id)) return []
    const said = receipt.counted && thanked.has(id)
    return [
      {
        receiptId: id as Id<'tabReceipts'>,
        role: receipt.role,
        thanked: said,
        // The writer's name goes to the reader only, once thanked.
        writerName:
          said && receipt.role === 'reader' ? receipt.writerName : null,
        thankedAt: said && receipt.role === 'reader' ? thanked.get(id)! : null,
      },
    ]
  })
}

const thanksSaid: string[] = []
let answerSay = () => {}
async function say({
  receiptId,
}: FunctionArgs<Say>): Promise<FunctionReturnType<Say>> {
  thanksSaid.push(receiptId)
  if (mode === 'slow' || mode === 'slow-fail')
    await new Promise<void>((resolve) => (answerSay = resolve))
  else await new Promise((resolve) => setTimeout(resolve, 150))
  if (mode === 'fail' || mode === 'slow-fail')
    throw new Error('[CONVEX] Server Error')
  if (/^[A-Z_]+$/.test(mode)) throw refusal(mode)
  const receipt = receipts.get(receiptId)
  if (receipt?.role !== 'writer') throw refusal('THANKS_NOT_ALLOWED')
  if (!receipt.counted) throw refusal('THANKS_NOT_COUNTED')
  const thankedAt = thanked.get(receiptId) ?? Date.now()
  // As the live client: the mutation resolves, then the reads change, in
  // one task.
  return new Promise((resolve) => {
    resolve({ thankedAt })
    thanked.set(receiptId, thankedAt)
    changed()
  })
}

Object.assign(window, {
  /** Every `thanks.say` that was sent. */
  thanksSaid,
  /** Answers the tap held by `?thanks=slow` or `?thanks=slow-fail`. */
  answerThanks: () => answerSay(),
  /** Answers the reads held by `?thanks=held` and `?receipt=held`. */
  answerThanksRead: () => {
    reading = true
    receiptHeld = false
    changed()
  },
  /** The tip's writer says thanks now, on their own device. */
  thankNow: (receiptId: string) => {
    thanked.set(receiptId, Date.now())
    changed()
  },
  /** The server no longer answers for this receipt. */
  leaveOut: (receiptId: string) => {
    left.add(receiptId)
    changed()
  },
})

/** As the live client: one answer per question, undefined until it is here,
 * an error handed back and not thrown. */
export function useQueries(
  queries: Record<string, { query: ForReceipts; args: unknown }>
): Record<string, FunctionReturnType<ForReceipts> | Error | undefined> {
  const [seen, setSeen] = useState(version)
  useEffect(() => {
    const listener = () => setSeen(version)
    listeners.add(listener)
    // What changed between the first draw and now is not missed.
    listener()
    return () => void listeners.delete(listener)
  }, [])
  return useMemo(
    () =>
      Object.fromEntries(
        Object.entries(queries).map(([key, { query, args }]) => {
          if (getFunctionName(query) !== 'thanks:forReceipts')
            throw new Error(`[fixture] ${getFunctionName(query)}`)
          const asked = args as FunctionArgs<ForReceipts>
          if (!reading || (receiptHeld && asked.receiptIds.length === 1))
            return [key, undefined]
          try {
            return [key, forReceipts(asked)]
          } catch (error) {
            return [key, error as Error]
          }
        })
      ),
    // `seen` is the server's state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queries, seen]
  )
}

export function useMutation(ref: FunctionReference<'mutation'>) {
  if (getFunctionName(ref) !== 'thanks:say')
    throw new Error(`[fixture] ${getFunctionName(ref)}`)
  return say
}

// `?supporter=`: the number for every tip sent that counts, a whole number
// from 1 to 2,000; none (default), the server's null; `slow`, no answer
// until `answerSupporter(n)`.
const supporter = params.get('supporter')
const mineOf = (number: number): FunctionReturnType<Mine> => {
  if (!Number.isInteger(number) || number < 1 || number > 2_000)
    throw new Error(`[fixture] no supporter has the number ${number}`)
  return { number }
}
const client = {
  async query(
    ref: FunctionReference<'query'>
  ): Promise<FunctionReturnType<Mine>> {
    if (getFunctionName(ref) !== 'supporters:mine')
      throw new Error(`[fixture] ${getFunctionName(ref)}`)
    if (supporter === 'slow')
      return new Promise((resolve) =>
        Object.assign(window, {
          answerSupporter: (number: number) => resolve(mineOf(number)),
        })
      )
    return supporter === null ? null : mineOf(Number(supporter))
  },
}
export const useConvex = () => client

/** For the account's own passkeys sheet, which here has its own source
 * (../you/passkeys.ts) and reads nothing. */
export function useQuery_experimental({
  query,
}: {
  query: FunctionReference<'query'>
}): never {
  throw new Error(`[fixture] ${getFunctionName(query)}`)
}
