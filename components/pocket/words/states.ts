import { money } from '@/lib/payments/money'
import {
  partsOf,
  type FigureKind,
  type WordsEntry,
  type WordsFigure,
} from '@/lib/pocket/tippedWords'

/** As Pocket and the receipts name them. */
export const STATE_NAMES: Record<FigureKind, string> = {
  arrived: 'Arrived',
  either: 'Arrived or paid to you',
  paid: 'Paid to you',
  coming: 'On its way',
  waiting: 'Waiting for balance',
}

/** The state one tip's share is counted in. */
export function stateOf(tip: WordsEntry): string | undefined {
  const kind = partsOf(tip)[0]?.kind
  return kind && STATE_NAMES[kind]
}

/** A share in dollars as they were at the time. Null for one too small for a
 * dollar figure, which has only its exact amount: never a rounded zero. */
export function dollarsOf({ cents }: WordsFigure) {
  const dollars = money(cents)
  return Number(dollars.display.replace(/[$,]/g, '')) > 0 ? dollars : null
}
