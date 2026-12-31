/**
 * A tip's calls belong to the page load they were made on
 * (`scripts/payments/sent-once.test.ts`).
 *
 * Convex's client keeps every mutation with no answer and sends it again
 * when it connects again. On a page that stayed open that is wanted: the
 * same call arrives, once. A page that was put away and came back is a new
 * load (lib/payments/pageLoad.ts), and there the same resend would send a
 * tip with no new press, before any code of the page is asked. So a prepare
 * or a voucher of an earlier load is answered here, on the device, with a
 * refusal: the call ends, the queue stops (lib/payments/send-queue.ts), and
 * the page asks the server what became of the tip
 * (lib/payments/leftovers.ts). It may have arrived the first time.
 *
 * A call is known by its tip and its press: the next press of a tip that was
 * not sent asks under the same id, and does not send the call of the one before.
 *
 * Every other message leaves as it is: a draft, a kept line and a question
 * are sent again as before.
 */
import { onDevice } from '@/lib/convex/onDevice'
import { pageLoad } from './pageLoad'

/** The calls that can send a tip, and the argument each is known by. */
const KNOWN_BY = {
  'tabs:prepareTip': 'requestId',
  'tabs:submitTip': 'prepareId',
} as const
export type TipCall = keyof typeof KNOWN_BY

/** The page no longer sends this tip: no confirmed refusal, so a tip whose
 * voucher may have left stays not known. */
export const NOT_THIS_LOAD = {
  code: 'NOT_THIS_LOAD',
  message: 'This page no longer sends this tip.',
}

/** The calls with no answer yet, each with the load it was made on. */
const calls = new Set<{
  path: string
  id: unknown
  press: unknown
  load: string
}>()

/** Makes a call that can send a tip, for this load of the page only. */
export async function sentOnce<T>(
  path: TipCall,
  id: string,
  /** The press in whose name it is made; none where the call names none. */
  press: string | undefined,
  make: () => Promise<T>
): Promise<T> {
  const call = { path, id, press, load: pageLoad.mark() }
  calls.add(call)
  try {
    return await make()
  } finally {
    calls.delete(call)
  }
}

/** The refusal for a tip's call of an earlier load; null for any other
 * message, which goes to the server. */
export function answerOnDevice(message: string): string | null {
  const load = pageLoad.mark()
  // Nothing is read of a message while no such call is open.
  if (![...calls].some((known) => known.load !== load)) return null
  let call: {
    type?: string
    udfPath?: string
    requestId?: number
    args?: Record<string, unknown>[]
  } | null
  try {
    call = JSON.parse(message)
  } catch {
    // Not a message this code knows: it leaves as it is.
    return null
  }
  const { type, udfPath, requestId, args } = call ?? {}
  if (type !== 'Mutation') return null
  if (udfPath !== 'tabs:prepareTip' && udfPath !== 'tabs:submitTip') return null
  const { [KNOWN_BY[udfPath]]: id, pressId: press } = args?.[0] ?? {}
  const same = [...calls].filter(
    (known) =>
      known.path === udfPath && known.id === id && known.press === press
  )
  // The same tip pressed again on this load: that press may send it.
  if (!same.length || same.some((known) => known.load === load)) return null
  return JSON.stringify({
    type: 'MutationResponse',
    requestId,
    success: false,
    result: NOT_THIS_LOAD.message,
    errorData: NOT_THIS_LOAD,
    logLines: [],
  })
}
onDevice.answer = answerOnDevice
