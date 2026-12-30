/**
 * The server's own record of the fixture's wallet tip, kept across a reload:
 * what `walletTips.receipt` answers, for the run in the page
 * (walletTipLoader.ts) and for the bar's own read after a reload
 * (convex-react.ts). Every tip is kept by its id, so tabs share this server
 * as they share the real one.
 */
import type { WalletTipReceiptView } from '../../../lib/walletTip/services'

export const VERIFIED = 'fixture.walletTip.verified'
export const SUBMISSION = 'fixture.walletTip.submission.'

export function receiptOf(submissionId: string): WalletTipReceiptView | null {
  const sub = localStorage.getItem(SUBMISSION + submissionId)
  if (!sub) return null
  const { id, txHash, amountCents, line, declined } = JSON.parse(sub) as {
    id: string
    txHash: string | null
    amountCents: number
    line: string | null
    declined: boolean
  }
  if (id !== submissionId) return null
  const base = {
    amountCents,
    writerName: 'Tomás Reyes',
    line,
    txHash,
    failureReason: null,
    paid: null,
  }
  if (declined)
    return {
      ...base,
      status: 'FAILED',
      uiState: 'failed',
      failureReason: 'wallet_rejected',
    }
  // The network ran the payment, and it failed there.
  if (txHash && localStorage.getItem(VERIFIED) === 'failed')
    return {
      ...base,
      status: 'FAILED',
      uiState: 'failed',
      failureReason: 'transaction_failed',
    }
  if (txHash && localStorage.getItem(VERIFIED) === '1')
    // $1 at the fixture's 10¢ price: 10 XLM, 2.5% to Quilltip.
    return {
      ...base,
      status: 'CONFIRMED',
      uiState: 'confirmed',
      paid: { gross: '100000000', fee: '2500000', net: '97500000' },
    }
  return { ...base, status: 'SUBMITTED', uiState: 'checking' }
}

/** The text of the last answer, for a reader that asks again and again. */
export const receiptText = (submissionId: string) =>
  JSON.stringify(receiptOf(submissionId))
