/**
 * Words on the balance, tip and earnings screens. Never "tab", "voucher",
 * "settle", "session key", "contract" or base units; a count of tips says
 * "tips", never readers or supporters.
 */
import { formatMoney } from './money'
import type { ActivityItem } from './types'

/** One of which nobody can tell whether it was sent: these words, the same as
 * the tip bar's (`TIP_LOST_WORDS` in system/money/tipNote.ts). */
const LOST = 'We can’t tell whether this tip was sent.'

/**
 * A row's label and detail, in the words the Balance uses (components/
 * pocket/copy.ts): "On its way" until a tip reaches who it is paid to, then
 * "Arrived". "Paid to your wallet" is only for collected money. Details
 * state exact amounts (`formatMoney`).
 */
export function statusCopy(item: ActivityItem): {
  label: string
  detail: string | null
  tone: 'plain' | 'done' | 'danger'
} {
  const reader = item.role === 'reader'
  // Quilltip is paid for a text it put up itself, never the text's author.
  const payee = item.credit ? 'Quilltip' : 'the writer'
  const short = (cents: number) => formatMoney(cents)
  switch (item.status) {
    case 'sending':
      return { label: 'Sending', detail: null, tone: 'plain' }
    case 'sent':
      return {
        label: 'On its way',
        detail: reader
          ? item.lagging
            ? `It is taking longer than usual to reach ${payee}.`
            : `It is on its way to ${payee}.`
          : item.lagging
            ? 'It is taking longer than usual to reach your earnings.'
            : 'It is on its way to your earnings.',
        tone: 'plain',
      }
    case 'on-chain':
      return {
        label: 'Arrived',
        detail: reader
          ? item.credit
            ? 'It reached Quilltip.'
            : "Added to the writer's earnings."
          : 'Added to your earnings, ready to withdraw.',
        tone: 'done',
      }
    case 'not-paid': {
      if (item.lost)
        return {
          label: LOST,
          detail: LOST,
          tone: 'plain',
        }
      if (item.stopped)
        return {
          label: 'Not sent',
          detail: 'This press sent nothing.',
          tone: 'plain',
        }
      if (item.notSent)
        return {
          label: 'Not sent, not charged',
          detail: 'Your earlier tip was not sent. You were not charged.',
          tone: 'plain',
        }
      // Part of it was paid when the reader's paid amount is above zero.
      // The writer's share of a part can still read $0.00: then it is a
      // part, with no amount said.
      const paid = reader ? item.paid.cents : item.paidNet.cents
      const whole = reader ? item.amount.cents : (item.net?.cents ?? 0)
      const rest = Math.max(0, whole - paid)
      const final = item.reason !== 'shortfall'
      if (item.paid.cents > 0 && !reader && paid <= 0)
        return {
          label: 'Paid in part',
          detail: final
            ? 'Part of this tip arrived. The rest did not complete.'
            : "Part of this tip arrived. The rest is waiting on the reader's balance.",
          tone: 'danger',
        }
      if (item.paid.cents > 0)
        return reader
          ? {
              label: 'Paid in part',
              detail: final
                ? `${short(paid)} was paid. ${short(rest)} is back in your balance.`
                : `${short(paid)} was paid. ${short(rest)} waits on your balance; add money and it goes through.`,
              tone: 'danger',
            }
          : {
              label: 'Paid in part',
              detail: final
                ? `${short(paid)} arrived. The rest did not complete.`
                : `${short(paid)} arrived. ${short(rest)} is waiting on the reader's balance.`,
              tone: 'danger',
            }
      if (!final)
        return reader
          ? {
              // "On hold" is the internal name only; both sides read this.
              label: 'Waiting for balance',
              detail:
                'Your balance was short when this was paid out. Add money and it goes through.',
              tone: 'danger',
            }
          : {
              label: 'Waiting for balance',
              detail: "Waiting on the reader's balance.",
              tone: 'danger',
            }
      // No part shown as paid: none, or one too small to show or not
      // recorded. Neither side is told of a charge or a refund.
      return {
        label: 'Did not complete',
        detail: 'This tip did not complete.',
        tone: 'danger',
      }
    }
  }
}

/** "3 tips", "1 tip". */
export function tipsCount(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'tip' : 'tips'}`
}

/** "Just now", "4 min ago", "2 h ago", or a date. */
export function whenCopy(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 45) return 'Just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return new Date(at).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
}

export const TX_LINK = (hash: string) =>
  `https://stellar.expert/explorer/testnet/tx/${hash}`
