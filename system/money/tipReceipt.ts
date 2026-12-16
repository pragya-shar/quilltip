import type { MoneyValue } from './figure'
import type { TipControlPhase } from './tip'

// After a duplicate reference: the receipt accepted for it decides what the
// tip control draws. Apart from system/money/tip.ts, so the tip bar's first
// load does not carry it; the money layer that reads a receipt loads it.

/** The tip the reader chose, by identity: what a receipt must match. */
export type TipIntent = { cents: number; writer: string; target: string }

/** A receipt accepted for a tip's reference (the money layer reads it). */
export type AcceptedReceipt = {
  amount: MoneyValue
  writer: string
  target: string
  /** How the screen names them: "Mara", "a line of “Twenty grams”". */
  writerName: string
  targetLabel: string | null
}

/**
 * After a duplicate reference, the receipt accepted for it decides. The
 * same amount, writer and article or line: Sent, with that receipt. Else
 * 'found': the receipt's own facts, nothing marked here and nothing shown
 * as sent to this article's writer.
 */
export function phaseAfterReceipt(
  intent: TipIntent,
  receipt: AcceptedReceipt
): TipControlPhase {
  const same =
    Math.round(receipt.amount.cents * 1e6) === Math.round(intent.cents * 1e6) &&
    receipt.writer === intent.writer &&
    receipt.target === intent.target
  return same
    ? { phase: 'sent', amount: receipt.amount }
    : {
        phase: 'found',
        receipt: {
          amount: receipt.amount,
          writerName: receipt.writerName,
          targetLabel: receipt.targetLabel,
        },
      }
}
