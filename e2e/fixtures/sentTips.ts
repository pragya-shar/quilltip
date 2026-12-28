import { fakePayments } from '../../lib/payments/fake'
import type { ActivityItem } from '../../lib/payments/types'
import type { AskTip } from '../../lib/pocket/askTip'

/** How many of the reader's tips the server lists first. */
export const FIRST_PAGE = 20
const DAY = 86_400_000

/** `?sent=21`: the reader sent this many tips, `sent-1` the newest. Null
 * without it: the scenario's own tips. */
export function sentTips(
  params: URLSearchParams,
  now: number
): ActivityItem[] | null {
  const count = Number(params.get('sent'))
  if (!count) return null
  const [tip] = fakePayments('ready', { now }).readerActivity.items
  return Array.from({ length: count }, (_, n) => ({
    ...tip!,
    id: `sent-${n + 1}`,
    requestId: `request-sent-${n + 1}`,
    at: now - n * 60_000,
  }))
}

/** `?thanked=21,2`: these of them were thanked, the first of them last, a day
 * apart: when each was said. */
export function thankedTips(
  params: URLSearchParams,
  newestAt: number
): Map<string, number> {
  const numbers = params.get('thanked')?.split(',') ?? []
  return new Map(numbers.map((n, i) => [`sent-${n}`, newestAt - i * DAY]))
}

/**
 * The server's answer about one tip by its id (`activity.sent`). `?ask=slow`:
 * none until `answerTip()`; `?ask=fails`: the read fails. `tipAsks` holds what
 * was asked.
 */
export function tipAnswers(params: URLSearchParams, tips: ActivityItem[]) {
  const tipAsks: string[] = []
  let answer = () => {}
  const held =
    params.get('ask') === 'slow'
      ? new Promise<void>((resolve) => (answer = resolve))
      : null
  Object.assign(window, { tipAsks, answerTip: () => answer() })
  const ask: AskTip = async (receiptId) => {
    tipAsks.push(receiptId)
    await held
    if (params.get('ask') === 'fails') throw new Error('[fixture] no answer')
    return tips.find((tip) => tip.id === receiptId) ?? null
  }
  return ask
}
