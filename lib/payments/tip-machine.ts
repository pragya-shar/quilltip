/**
 * The tip control's state machine: one tap sends at once; the
 * control says "Sent" only after the server accepts; there is no Undo; a
 * second tap while a tip is in flight does nothing; offline and a low
 * balance are refused before anything is sent.
 *
 * `job` is what the runtime knows about the tip in flight (from its own send
 * or, after a reload, from the session listing the request as accepted).
 */
import { refusalIsFinal, tipOutcome } from '@/system/money/tipOutcome'
import { formatMoney, tipAmount } from './money'
import type { Cents, FoundTip, Money, TipPhase } from './types'

/**
 * - `checking`: the signed voucher may have reached the server and no
 *   answer came; the same request is reconciled (lib/payments/reconcile.ts).
 * - `sent`: accepted, with its receipt when the server's answer gave it.
 * - `found`: a receipt exists for the request, and it is not this tip.
 * - `failed`: its code's outcome decides (`tipOutcome`): a refusal is
 *   final; any other code is still not known.
 * - `dropped`: the press was let go before anything of it was written
 *   (lib/payments/publishTip.ts): the control is free for the next one.
 */
export type JobStatus =
  | { status: 'sending' }
  | { status: 'checking' }
  | { status: 'sent'; receiptId?: string }
  | { status: 'found'; receipt: FoundTip }
  /** Not known, and it can no longer be found out here: not a refusal. */
  | { status: 'unconfirmed' }
  | { status: 'failed'; code: string }
  | { status: 'dropped' }

export type TapCheck = {
  online: boolean
  /** Null until the balance is read: nothing is sent then. */
  available: Money | null
  /** Null when the reader can tip here. */
  unavailable: string | null
}

export type TapDecision =
  | { send: true; phase: TipPhase }
  | { send: false; phase: TipPhase }

/** What a tap does, from the current phase and the checks before sending. */
export function onTap(
  phase: TipPhase,
  cents: Cents,
  check: TapCheck,
  requestId: string
): TapDecision {
  // Double tap: one tip in flight at a time, and none while the last one
  // still shows as just accepted.
  // Not known yet: nothing new is sent for that press, and none beside it.
  // Could not be confirmed: the tip may have gone through, so a press on
  // the control sends nothing; a new tip goes only through the reader's
  // separate choice (`TipController.tipAgain`).
  if (
    phase.phase === 'sending' ||
    phase.phase === 'sent' ||
    phase.phase === 'checking' ||
    phase.phase === 'unconfirmed'
  )
    return { send: false, phase }
  const amount = tipAmount(cents)
  if (check.unavailable) return { send: false, phase }
  if (!check.online) return { send: false, phase: { phase: 'offline', amount } }
  if (!check.available) return { send: false, phase }
  if (cents > check.available.cents)
    return {
      send: false,
      phase: { phase: 'needs-funds', amount, available: check.available },
    }
  return { send: true, phase: { phase: 'sending', requestId, amount } }
}

/**
 * A control's tap, decided and recorded at once: reads the control's phase
 * from `phases` and writes the next one back before anything is sent, so a
 * second tap in the same tick, or while one is sending or just accepted, is
 * ignored (never queued), synchronously, before any await.
 */
export function tapOnce(
  phases: Record<string, TipPhase>,
  id: string,
  cents: Cents,
  check: TapCheck,
  requestId: string
): TapDecision {
  const decision = onTap(
    phases[id] ?? { phase: 'idle' },
    cents,
    check,
    requestId
  )
  phases[id] = decision.phase
  return decision
}

/**
 * The phase when the connection comes back: a control that refused a tap
 * as offline is ready again. Nothing is sent by this; the next tap decides.
 */
export function onOnline(phase: TipPhase, online: boolean): TipPhase {
  return online && phase.phase === 'offline' ? { phase: 'idle' } : phase
}

/** The signer's refusal of a press because the price rose between the
 * press and its prepare (the prepared amount is below the press's least). */
const PRICE_ROSE = 'STOPPED_below_limit'
/** The price pause met at a press: the bar says the pause, not a refusal
 * with Try again. */
const PRICE_PAUSE = 'STOPPED_price_out_of_bounds'

/**
 * The phase once the runtime reports on the tip in flight. A tip not known
 * yet (`checking`) is ended only by its own request: as sent, as found, or
 * as a confirmed refusal. A code that is not a refusal never reads as one.
 *
 * `pricePaused`: tips from the balance are paused on this device now. A
 * press refused because the price rose before its prepare is then the
 * pause met at that press, and the button stays off until the pause ends.
 * Otherwise it is a refusal the next press, at the current price, passes.
 */
export function onJob(
  phase: TipPhase,
  job: JobStatus | undefined,
  pricePaused = false
): TipPhase {
  if (!job) return phase
  if (phase.phase !== 'sending' && phase.phase !== 'checking') return phase
  const { requestId, amount } = phase
  // Nobody pressed for it on this page: the control is free again, and the
  // end is said elsewhere (`earlier` in types.ts).
  if (
    phase.phase === 'checking' &&
    phase.earlier &&
    (job.status === 'sent' ||
      (job.status === 'failed' && tipOutcome(job.code) === 'refused'))
  )
    return { phase: 'idle' }
  if (pricePaused && job.status === 'failed' && job.code === PRICE_ROSE)
    job = { status: 'failed', code: PRICE_PAUSE }
  switch (job.status) {
    case 'sent':
      return { phase: 'sent', requestId, amount }
    case 'found':
      return { phase: 'found', receipt: job.receipt }
    case 'unconfirmed':
      return {
        phase: 'unconfirmed',
        amount,
        requestId,
        ...(phase.phase === 'checking' && phase.earlier
          ? { earlier: true as const }
          : {}),
      }
    case 'dropped':
      return { phase: 'idle' }
    case 'checking':
      return phase.phase === 'checking'
        ? phase
        : { phase: 'checking', requestId, amount }
    case 'failed':
      return tipOutcome(job.code) === 'refused'
        ? refusalIsFinal(job.code)
          ? {
              phase: 'failed',
              code: job.code,
              amount,
              requestId,
              final: 'mismatch',
            }
          : { phase: 'failed', code: job.code, amount, requestId }
        : phase.phase === 'checking'
          ? phase
          : { phase: 'checking', requestId, amount }
    default:
      // A resend of the same request keeps "checking" until it ends.
      return phase
  }
}

/** Phases a job still moves: a tip in flight, or one not known yet. */
export function awaitsJob(
  phase: TipPhase
): phase is Extract<TipPhase, { phase: 'sending' | 'checking' }> {
  return phase.phase === 'sending' || phase.phase === 'checking'
}

/** "Tip $1", "Tip this line $1", "Sending $1", "Sent $1", "Try again". */
export function tipLabel(
  phase: TipPhase,
  amount: Money | null,
  passage: boolean
): string {
  const short = (m: Money) => m.short ?? formatMoney(m.cents, { short: true })
  switch (phase.phase) {
    case 'sending':
      return `Sending ${short(phase.amount)}`
    case 'sent':
      return `Sent ${short(phase.amount)}`
    case 'failed':
      return 'Try again'
    case 'checking':
      return `Checking your tip ${short(phase.amount)}`
    case 'offline':
      return 'Offline'
    default:
      if (!amount) return passage ? 'Tip this line' : 'Tip'
      return passage ? `Tip this line ${short(amount)}` : `Tip ${short(amount)}`
  }
}
