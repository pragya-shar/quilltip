/**
 * One wallet tip, from the press to its verified end, as phases the sheet
 * draws. Pure orchestration over `WalletTipServices`: no React, no network
 * of its own, so tests drive every path.
 *
 * Rules:
 * - One press, one approval. With a wallet already connected the tip is
 *   prepared and the wallet asked at once; otherwise the reader chooses a
 *   wallet, and the tip follows the connection with no second press.
 * - "Sent" only from the server's verified receipt (`confirmed`). A hash
 *   from the network is Sending, never Sent.
 * - The tip is kept in local storage from before the server prepares it
 *   until its end is shown, so the wallet's return, a slow index and a
 *   reload all come back to the same tip. While it is open, a press shows
 *   it again instead of starting another.
 * - A declined or closed wallet spends nothing and says so.
 */
import {
  clearPending,
  readPending,
  writePending,
  type PendingWalletTip,
} from './pending'
import type {
  WalletRow,
  WalletTipReceiptView,
  WalletTipRequest,
  WalletTipServices,
} from './services'
import { WORDS, refusalWords } from './words'

export type WalletTipPhase =
  /** Reading this browser's open tip and the connected wallet. */
  | { phase: 'loading' }
  /** No wallet known here: the reader chooses one. */
  | { phase: 'choose'; connecting: string | null; note: string | null }
  | { phase: 'preparing' }
  /** The wallet's prompt is open. */
  | { phase: 'approve' }
  /** Sent, or may have been: the server is checking it. */
  | { phase: 'sending' }
  /** After a reload: prepared, no send seen from this page. */
  | { phase: 'waiting' }
  /** Verified on chain by the server. */
  | { phase: 'sent'; receipt: WalletTipReceiptView }
  | { phase: 'cancelled' }
  /** Stopped before anything was signed or sent. */
  | { phase: 'not-sent'; message: string }
  /** Money may have moved but did not match: never offered again. */
  | { phase: 'review'; message: string }

/** Phases after which this browser may start another wallet tip. */
export function isFinal(phase: WalletTipPhase['phase']): boolean {
  return (
    phase === 'sent' ||
    phase === 'cancelled' ||
    phase === 'not-sent' ||
    phase === 'review'
  )
}

/**
 * The phase a receipt shows. `sentSeen`: this page saw the network take
 * it, so an unconfirmed receipt is Sending; otherwise (a reload before the
 * send was seen) it is Waiting until the server knows more.
 */
export function receiptPhase(
  receipt: WalletTipReceiptView,
  sentSeen: boolean
): WalletTipPhase {
  switch (receipt.uiState) {
    case 'confirmed':
      return { phase: 'sent', receipt }
    case 'checking':
      return receipt.txHash || sentSeen
        ? { phase: 'sending' }
        : { phase: 'waiting' }
    case 'failed':
      return receipt.failureReason?.startsWith('wallet_rejected')
        ? { phase: 'cancelled' }
        : { phase: 'not-sent', message: WORDS.failed }
    case 'expired':
      return { phase: 'not-sent', message: WORDS.notSent }
    case 'mismatch_author':
      return { phase: 'review', message: WORDS.paidElsewhere }
    case 'mismatch_review':
      return { phase: 'review', message: WORDS.review }
  }
}

export type WalletTipRun = {
  /** Resumes this browser's open tip, or starts this one. */
  start(): Promise<void>
  /** The reader chose a wallet on the choice. */
  choose(row: Pick<WalletRow, 'id'>): Promise<void>
  /** Stops following; the tip itself goes on and stays kept. */
  stop(): void
}

export function walletTipRun(
  services: WalletTipServices,
  request: WalletTipRequest,
  emit: (phase: WalletTipPhase) => void
): WalletTipRun {
  let stopped = false
  let unwatch: (() => void) | null = null
  let busy = false
  const store = () => services.store()
  let said: WalletTipPhase | null = null
  const say = (phase: WalletTipPhase) => {
    if (stopped) return
    // The same plain phase twice (Sending from the network, then from the
    // result) draws nothing new.
    if (Object.keys(phase).length === 1 && said?.phase === phase.phase) return
    said = phase
    emit(phase)
  }

  const end = (pending: PendingWalletTip, phase: WalletTipPhase) => {
    clearPending(pending.requestId, store())
    unwatch?.()
    unwatch = null
    say(phase)
  }

  const follow = (pending: PendingWalletTip, sentSeen: boolean) => {
    if (!pending.submissionId) return
    unwatch?.()
    unwatch = services.watch(
      pending.submissionId,
      pending.observerKey,
      (receipt) => {
        if (stopped || !receipt) return
        const phase = receiptPhase(
          receipt,
          sentSeen || readPending(store())?.txHash != null
        )
        if (isFinal(phase.phase)) end(pending, phase)
        else say(phase)
      }
    )
  }

  const pay = async (address: string) => {
    if (busy) return
    busy = true
    let pending: PendingWalletTip = {
      requestId: services.newRequestId(),
      observerKey: services.newObserverKey(),
      articleId: request.articleId,
      submissionId: null,
      txHash: null,
      line: request.line,
      amountCents: request.amountCents,
      startedAt: services.now(),
    }
    writePending(pending, store())
    say({ phase: 'preparing' })
    const keep = (next: Partial<PendingWalletTip>) => {
      pending = { ...pending, ...next }
      writePending(pending, store())
    }
    let result
    try {
      result = await services.pay({
        request,
        requestId: pending.requestId,
        observerKey: pending.observerKey,
        address,
        onPrepared: (submissionId) => keep({ submissionId }),
        onSigning: () => say({ phase: 'approve' }),
        onSent: (txHash) => {
          keep({ txHash })
          say({ phase: 'sending' })
        },
      })
    } catch {
      // Unknown: if the server holds it, follow it; else nothing was sent.
      busy = false
      if (pending.submissionId) {
        say({ phase: pending.txHash ? 'sending' : 'waiting' })
        follow(pending, pending.txHash !== null)
      } else end(pending, { phase: 'not-sent', message: WORDS.failed })
      return
    }
    busy = false
    switch (result.kind) {
      case 'sent':
        keep({ submissionId: result.submissionId, txHash: result.txHash })
        say({ phase: 'sending' })
        follow(pending, true)
        return
      case 'tracking':
        keep({ submissionId: result.submissionId })
        say({ phase: 'sending' })
        follow(pending, true)
        return
      case 'cancelled':
        end(pending, { phase: 'cancelled' })
        return
      case 'refused':
        end(pending, { phase: 'not-sent', message: refusalWords(result.code) })
        return
      case 'not-sent':
        end(pending, { phase: 'not-sent', message: result.message })
        return
    }
  }

  return {
    async start() {
      const open = readPending(store())
      if (open) {
        // Prepared before the page went away, or not even that: before the
        // server held it nothing could be signed, so it is let go.
        if (!open.submissionId) {
          clearPending(open.requestId, store())
        } else {
          say({ phase: open.txHash ? 'sending' : 'waiting' })
          follow(open, open.txHash !== null)
          return
        }
      }
      say({ phase: 'loading' })
      let address: string | null = null
      try {
        address = await services.connection()
      } catch {
        address = null
      }
      if (stopped) return
      if (address) return pay(address)
      say({ phase: 'choose', connecting: null, note: null })
    },
    async choose(row) {
      if (busy) return
      say({ phase: 'choose', connecting: row.id, note: null })
      let address: string
      try {
        address = await services.connect(row.id)
      } catch (error) {
        // Closing the wallet's own prompt spends nothing either.
        say({
          phase: 'choose',
          connecting: null,
          note: connectNote(error),
        })
        return
      }
      if (stopped) return
      await pay(address)
    },
    stop() {
      stopped = true
      unwatch?.()
      unwatch = null
    },
  }
}

/** Why a connection did not happen, in the reader's words. */
function connectNote(error: unknown): string {
  const kind = (error as { kind?: string } | null)?.kind
  if (kind === 'cancelled' || kind === 'rejected')
    return 'You closed your wallet. Nothing was sent.'
  if (kind === 'wrong-network')
    return 'Switch your wallet to Stellar testnet, then choose it again. Nothing was sent.'
  if (kind === 'popup-blocked')
    return 'Your browser blocked the wallet’s window. Allow it, then choose the wallet again.'
  if (kind === 'no-wallet' || kind === 'unsupported')
    return 'That wallet cannot be used here. Choose another.'
  return 'Your wallet did not connect. Nothing was sent.'
}
