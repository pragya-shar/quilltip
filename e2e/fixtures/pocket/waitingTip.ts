import { useMemo, useSyncExternalStore } from 'react'
import { money } from '../../../lib/payments/money'
import { pageOutbox, type OutboxEntry } from '../../../lib/payments/outbox'
import { pageLoad } from '../../../lib/payments/pageLoad'
import { reserveTip } from '../../../lib/payments/reservedTips'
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
 * engine does with it, on the page's own store and outbox, and nothing goes by
 * itself here either:
 *
 *   ?waiting-tip          a press on Send is taken: the tip is on its way
 *   ?waiting-tip=missed   it is not taken: the tip waits as before
 *   ?waiting-tip=held     nobody says, until `answerSend('taken' | 'missed')`
 *   ?stop=                why no tip can go out: `closing` (a withdrawal of
 *                         the balance), `none` (no balance), `short` (a cent
 *                         less than the tip), `off` (tips are off).
 *                         `setStop()` changes it, null for an open one.
 *   ?linked               its article has an address, so its receipt has
 *                         "Read more"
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
type Stop = 'closing' | 'none' | 'short' | 'off'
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

  const requestId = 'request-waiting'
  const outbox = pageOutbox()
  const { session } = paymentsStore.get()
  const kept: OutboxEntry = {
    requestId,
    load: pageLoad.mark(),
    userId: session?.split('|')[0] ?? '',
    pressedFor: session ?? '',
    articleId: 'article-waiting',
    passage: null,
    amountCents: 100,
    estimate: '1',
    createdAt: Date.now(),
    waiting: true,
    meta: {
      articleTitle: 'An article',
      writerName: 'A writer',
      href: params.has('linked') ? '/a-writer/an-article' : null,
    },
  }
  if (answer !== null && session) {
    outbox.put(kept)
    // As the engine does before it shows a balance, so before Send can stand.
    // A press from before a claim is dropped by it, and says so.
    paymentsActions.claim(session)
  }
  /** The press waits for the lock of this page load, until its answer. */
  let unlock: () => void = () => {}
  const take = () => {
    if (!session) return
    if (paymentsActions.takeWaiting(session).length) unlock = reserveTip(kept)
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
  window.answerSend = (how) => {
    unlock()
    if (how === 'missed') return paymentsActions.missWaiting(requestId, session)
    outbox.update(requestId, { waiting: undefined })
    window.moveWaiting('sending')
  }
  paymentsActions.sendWaiting = (id, down) => {
    sends.push(id)
    send(id, down)
    take()
    if (answer !== 'held')
      setTimeout(
        () => window.answerSend(answer === 'missed' ? 'missed' : 'taken'),
        100
      )
  }

  const itemNow = (item: ActivityItem): ActivityItem[] => {
    if (item.status !== 'sending') return [item]
    const tip = { ...item, requestId, amount: money(100) }
    if (place === 'gone') return []
    if (place === 'refused') {
      // The same tip, in the row that the money layer makes of its end.
      const { counterparty, article, passage } = item
      return [{ ...notSentTip(now), requestId, counterparty, article, passage }]
    }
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
    /** The balance, with what stops a tip now. One tip can be as much as $5
     * here, as on the live page: this one is $1. */
    useStop(balance: BalanceView): BalanceView {
      const why = useSyncExternalStore(subscribe, () => stop)
      return useMemo(() => {
        const open =
          answer !== null && balance.limits
            ? { ...balance, limits: { ...balance.limits, perTip: money(500) } }
            : balance
        if (why === null) return open
        if (why === 'short') return { ...open, available: money(99) }
        if (why === 'off')
          return {
            ...open,
            settlement: { ...open.settlement, enabled: false },
          }
        return scenario(why, now, 'reader').balance
      }, [balance, why])
    },
  }
}
