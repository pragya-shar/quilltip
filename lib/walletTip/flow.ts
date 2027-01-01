/**
 * One wallet tip, from the press to its verified end, as phases the tip bar
 * draws. Pure orchestration over `WalletTipServices`: no React, no network
 * of its own, so tests drive every path.
 *
 * Rules:
 * - One press, one approval. With a wallet already connected the tip is
 *   prepared and the wallet asked at once; otherwise the reader chooses a
 *   wallet, and the tip follows the connection with no second press.
 * - "Sent" only from the server's verified receipt (`confirmed`). A hash
 *   from the network is Sending, never Sent.
 * - The tip is kept in the tab's session storage from before the server
 *   prepares it until its end is shown, so the wallet's return, a slow
 *   index and a reload of the tab all come back to the same tip. While it
 *   is open, a press in that tab shows it again instead of starting
 *   another; another tab starts its own.
 * - A declined or closed wallet spends nothing and says so.
 * - The kept tip lets the tab go by itself once the tip can no longer land
 *   (`releaseAt`, the server's `maxTime` on the server's clock), so a
 *   reload during the wallet's prompt, or a server that never learns the
 *   outcome, cannot block it.
 * - A receipt that goes away after it was read was deleted by the server
 *   as unsent: nothing was sent. With a hash known here it was sent, and only
 *   the row is missing: that proves nothing.
 * - Where nobody heard the end, in either of these two ways, a note stays in
 *   the tip's place (`leaveUnconfirmed`) until the reader has put the words
 *   away, or until this page hears the end after all. None stays of a tip
 *   whose reader has left.
 * - A sent hash the server has not got is recorded again.
 */
import {
  clearKnown,
  clearPending,
  holdsBrowser,
  leaveUnconfirmed,
  LEFT,
  readPending,
  readUnconfirmed,
  releaseAt,
  tabObserverKey,
  writePending,
  type PendingWalletTip,
} from './pending'
import { announceWalletTipSent } from './sent'
import type {
  WalletRow,
  WalletTipReceiptView,
  WalletTipRequest,
  WalletTipServices,
} from './services'
import { WORDS, refusalWords, type WalletTipWay } from './words'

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
  /** Paid nobody, and never will: stopped before it was sent, or failed on
   * the network. `way`: the one way on, when the words alone do not say
   * it. */
  | { phase: 'not-sent'; message: string; way?: WalletTipWay }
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
      if (receipt.failureReason?.startsWith('wallet_rejected'))
        return { phase: 'cancelled' }
      // The server keeps the hash of a failed tip only when the network ran
      // it. One that stopped, or that the network refused, has none.
      return {
        phase: 'not-sent',
        message: receipt.txHash ? WORDS.failedAfterSend : WORDS.failed,
      }
    case 'expired':
      // Its payment is in no ledger that could take it. A tip that was sent
      // can still have run there, and failed.
      return {
        phase: 'not-sent',
        message:
          receipt.txHash || sentSeen ? WORDS.failedAfterSend : WORDS.notSent,
      }
    case 'mismatch_author':
      return { phase: 'review', message: WORDS.paidElsewhere }
    case 'mismatch_review':
      return { phase: 'review', message: WORDS.review }
  }
}

export type WalletTipRun = {
  /** Resumes this browser's open tip, or starts this one. `ask`: the reader
   * chooses a wallet first, with one connected or not. */
  start(options?: { ask?: boolean }): Promise<void>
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
  let release: ReturnType<typeof setTimeout> | null = null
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

  const unfollow = () => {
    unwatch?.()
    unwatch = null
    if (release !== null) clearTimeout(release)
    release = null
  }

  const end = (pending: PendingWalletTip, phase: WalletTipPhase) => {
    // Once it was stopped, a note in the slot can be about a later tip.
    const clear = stopped ? clearPending : clearKnown
    clear(pending.requestId, store())
    unfollow()
    if (phase.phase === 'sent')
      announceWalletTipSent({
        requestId: pending.requestId,
        articleId: pending.articleId,
        amountCents: pending.amountCents,
        line: pending.line,
      })
    say(phase)
  }

  /** Nobody heard how it ended, and it may still arrive. */
  const endUnconfirmed = (pending: PendingWalletTip) => {
    leaveUnconfirmed(pending, store())
    unfollow()
    say({ phase: 'not-sent', message: WORDS.unconfirmed })
  }

  const follow = (pending: PendingWalletTip, sentSeen: boolean) => {
    const submissionId = pending.submissionId
    if (!submissionId) return
    unfollow()
    let recorded = false
    let seen = false
    unwatch = services.watch(submissionId, pending.observerKey, (receipt) => {
      if (stopped) return
      if (!receipt) {
        if (!seen) return
        // The server deletes a tip only once no ledger can take it. One the
        // network took can also be missing from an older copy of its
        // database: that proves nothing.
        const kept = readPending(store())
        const sent =
          sentSeen || (kept?.requestId === pending.requestId && kept.txHash)
        if (sent) endUnconfirmed(pending)
        else end(pending, { phase: 'not-sent', message: WORDS.notSent })
        return
      }
      seen = true
      const kept = readPending(store())
      const hash = kept?.requestId === pending.requestId ? kept.txHash : null
      // Sent, but the server has no hash (its record call failed, or the
      // page went away first): record it again, once per follow.
      if (hash && !receipt.txHash && !recorded) {
        recorded = true
        void services
          .record(submissionId, pending.observerKey, hash)
          .catch(() => undefined)
      }
      const phase = receiptPhase(receipt, sentSeen || hash !== null)
      if (isFinal(phase.phase)) end(pending, phase)
      else say(phase)
    })
    // The browser is let go once the tip can no longer land, whatever the
    // server has said by then.
    const kept = readPending(store())
    const current = kept?.requestId === pending.requestId ? kept : pending
    release = setTimeout(
      () => endUnconfirmed(current),
      Math.max(0, releaseAt(current) - services.now())
    )
  }

  const pay = async (address: string) => {
    if (busy) return
    busy = true
    let pending: PendingWalletTip = {
      requestId: services.newRequestId(),
      observerKey: tabObserverKey(services.newObserverKey, store()),
      articleId: request.articleId,
      submissionId: null,
      txHash: null,
      maxTime: null,
      clockOffsetMs: 0,
      line: request.line,
      amountCents: request.amountCents,
      startedAt: services.now(),
      reader: request.reader,
    }
    writePending(pending, store())
    say({ phase: 'preparing' })
    const keep = (next: Partial<PendingWalletTip>) => {
      // It stays its reader's only while the slot names them. They can have
      // left since (`settleReader`), and a sign-out can have emptied the slot.
      const there = readPending(store()) ?? readUnconfirmed(store())
      const reader = there?.reader === pending.reader ? pending.reader : LEFT
      pending = { ...pending, ...next, reader }
      writePending(pending, store())
    }
    let result
    try {
      result = await services.pay({
        request,
        requestId: pending.requestId,
        observerKey: pending.observerKey,
        address,
        onPrepared: (submissionId, maxTime, serverNow) =>
          keep({
            submissionId,
            maxTime,
            clockOffsetMs: serverNow - services.now(),
          }),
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
        end(pending, {
          phase: 'not-sent',
          message: result.message,
          ...(result.way ? { way: result.way } : {}),
        })
        return
    }
  }

  return {
    async start({ ask = false } = {}) {
      const open = readPending(store())
      if (open) {
        // Not prepared before the page went away (nothing could be signed),
        // or past the time it can land: it is let go.
        if (!holdsBrowser(open, services.now())) {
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
        if (!ask) address = await services.connection()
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
      unfollow()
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
