/**
 * What Tip from wallet reaches beyond the page: the wallet, the Quilltip
 * server and Stellar testnet. The live services (`./live.ts`) load with the
 * sheet; a fixture supplies its own at this seam.
 */
import type { WalletRow } from '@/lib/addMoney/services'
import type { PendingLine } from './pending'
import type { WalletTipWay } from './words'

export type { WalletRow }

/** What the reader asked for, fixed at the press. */
export type WalletTipRequest = {
  articleId: string
  articleSlug: string
  amountCents: number
  /** The chosen line, or null for the article. */
  line: PendingLine | null
  /**
   * The writer's payout address the page was given, when it has one: the
   * prepared payee must be this address, or nothing is signed.
   */
  payee: string | null
  /** The account that is here at the press, null for nobody signed in: what
   * the tab keeps of the tip is for them alone. */
  reader: string | null
}

/** The receipt fields the sheet reads (`walletTips.receipt`). */
export type WalletTipReceiptView = {
  status: string
  uiState:
    | 'checking'
    | 'confirmed'
    | 'mismatch_author'
    | 'mismatch_review'
    | 'failed'
    | 'expired'
  failureReason: string | null
  txHash: string | null
  amountCents: number
  writerName: string
  line: string | null
  /** Verified on-chain base units, once confirmed. */
  paid: { gross: string; fee: string; net: string } | null
}

/** How one pay attempt ended on this page. */
export type PayResult =
  /** The wallet sent it; only the server's check can make it Sent. */
  | { kind: 'sent'; submissionId: string; txHash: string }
  /** It may have landed: follow it, never send it again. */
  | { kind: 'tracking'; submissionId: string }
  /** The reader declined or closed the wallet: nothing signed or sent. */
  | { kind: 'cancelled'; submissionId: string | null }
  /** The server refused before anything was signed. */
  | { kind: 'refused'; code: string | null; submissionId: string | null }
  /**
   * It stopped before it was sent; the reason in the reader's words. `way`:
   * the one way on, when the words alone do not say it.
   */
  | {
      kind: 'not-sent'
      submissionId: string | null
      message: string
      way?: WalletTipWay
    }

export type PayInput = {
  request: WalletTipRequest
  requestId: string
  observerKey: string
  /** The connected wallet's address: the payer. */
  address: string
  /**
   * The server holds the tip until `maxTime` (Unix seconds, its clock),
   * and answered at `serverNow` (ms, its clock): kept so a reload can
   * follow it and the tab measures `maxTime` on the server's clock.
   */
  onPrepared: (submissionId: string, maxTime: number, serverNow: number) => void
  /** The wallet is asked now. */
  onSigning: () => void
  /** The network took it; the hash is kept before it is recorded. */
  onSent: (txHash: string) => void
}

export type WalletTipServices = {
  /** The wallet already connected here, read without a prompt, or null. */
  connection(): Promise<string | null>
  wallets(): Promise<WalletRow[]>
  /** Connects the chosen wallet; throws a wallet error when it does not. */
  connect(walletId: string): Promise<string>
  pay(input: PayInput): Promise<PayResult>
  /** Records a sent hash again, when the server has not got it. */
  record(
    submissionId: string,
    observerKey: string,
    txHash: string
  ): Promise<void>
  /** Follows the receipt; returns the stop. */
  watch(
    submissionId: string,
    observerKey: string,
    onReceipt: (receipt: WalletTipReceiptView | null) => void
  ): () => void
  /** A new random observer key (64 hex digits); the flow keeps one. */
  newObserverKey(): string
  newRequestId(): string
  now(): number
  store(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
}
