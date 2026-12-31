import { useMemo, useSyncExternalStore } from 'react'
import { money } from '../../../lib/payments/money'
import { paymentsStore } from '../../../lib/payments/store'
import { paymentsActions } from '../../../lib/payments/storeActions'
import type {
  ActivityItem,
  ActivityView,
  BalanceView,
} from '../../../lib/payments/types'
import { notSentTip, scenario } from './scenarios'

/**
 * `?waiting-tip`: the reader's tip that is sending was kept unsent (an account
 * switch), a $1 tip that goes only on their press. This is what the payments
 * engine does with it, and nothing goes by itself here either:
 *
 *   ?waiting-tip          a press on Send is taken: the tip is on its way
 *   ?waiting-tip=missed   it is not taken: the tip waits as before
 *   ?waiting-tip=held     nobody says, until `answerSend('taken' | 'missed')`
 *   ?stop=                why no tip can go out: `closing` (a withdrawal of
 *                         the balance), `none` (no balance), `off` (tips are
 *                         off). `setStop()` changes it, null for an open one.
 *   window.__sends()      the tips a press asked to send, in order
 *   ?place=               where it stands at first (`moveWaiting`)
 *   window.moveWaiting()  what the list does with it: `waits`, `sending`,
 *                         `asked` (made by another page load, so only its
 *                         outcome is asked), `gone` (not in the list) or
 *                         `refused`
 */
declare global {
  interface Window {
    __sends: () => string[]
    answerSend: (how: 'taken' | 'missed') => void
    setStop: (next: Stop | null) => void
    moveWaiting: (next: Place) => void
  }
}
type Stop = 'closing' | 'none' | 'off'
type Place = 'waits' | 'sending' | 'asked' | 'gone' | 'refused'

export function waitingTipFixture(params: URLSearchParams, now: number) {
  const answer = params.get('waiting-tip')
  let stop = params.get('stop') as Stop | null
  let place = (params.get('place') ?? 'waits') as Place
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach((listener) => listener())
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }

  const sends: string[] = []
  const send = paymentsActions.sendWaiting
  window.__sends = () => [...sends]
  window.setStop = (next) => {
    stop = next
    changed()
  }
  window.moveWaiting = (next) => {
    place = next
    changed()
  }
  // The tip leaves the engine's list and gets its answer in one step.
  window.answerSend = (how) => {
    const { waitingSends, missedSends } = paymentsStore.get()
    paymentsStore.set({
      waitingSends: [],
      ...(how === 'missed'
        ? {
            missedSends: {
              ...missedSends,
              ...Object.fromEntries(
                waitingSends.map((sent) => [sent.requestId, true as const])
              ),
            },
          }
        : {}),
    })
    if (how === 'taken') window.moveWaiting('sending')
  }
  paymentsActions.sendWaiting = (requestId, down) => {
    sends.push(requestId)
    send(requestId, down)
    if (answer !== 'held')
      setTimeout(
        () => window.answerSend(answer === 'missed' ? 'missed' : 'taken'),
        100
      )
  }

  const itemNow = (item: ActivityItem): ActivityItem[] => {
    if (item.status !== 'sending') return [item]
    const requestId = item.requestId ?? 'request-waiting'
    const tip = { ...item, requestId, amount: money(100) }
    if (place === 'gone') return []
    if (place === 'refused') return [{ ...notSentTip(now), requestId }]
    if (place === 'asked') return [{ ...tip, checking: true as const }]
    return [place === 'waits' ? { ...tip, waiting: true as const } : tip]
  }

  return {
    /** The reader's own list, with this tip as it is now. */
    useList(view: ActivityView): ActivityView {
      const at = useSyncExternalStore(subscribe, () => place)
      return useMemo(
        () =>
          answer === null || !at
            ? view
            : { ...view, items: view.items.flatMap(itemNow) },
        [view, at]
      )
    },
    /** The balance, with what stops a tip now. */
    useStop(balance: BalanceView): BalanceView {
      const why = useSyncExternalStore(subscribe, () => stop)
      return useMemo(() => {
        if (why === null) return balance
        if (why === 'off')
          return {
            ...balance,
            settlement: { ...balance.settlement, enabled: false },
          }
        return scenario(why, now, 'reader').balance
      }, [balance, why])
    },
  }
}
