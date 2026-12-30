/**
 * One tab tip, end to end on the client (05-flows-and-admin.md, section 5.6;
 * lib/stellar/v2/tab/README.md, "Tipping from the tab"):
 *
 * 1. `tabs.prepareTip` with a new `requestId`.
 * 2. `signTabTip`: no wallet prompt. On `retry_prepare`, prepare once more
 *    with a new `requestId`. On `stop`, do not sign. A first id that was
 *    named to the server before this press (`tooOld`) may bring a prepare
 *    that has ended or is about to: it is replaced the same way, unsigned.
 *    A press that is old by the time the key would sign (`press_old`) signs
 *    nothing: its prepare is closed, and it ends as a tip that took too long.
 * 3. `tabs.submitTip`. A lost response (a network error) resubmits the same
 *    `submit` argument, never a new signature. Once signed, a new
 *    voucher requires another press.
 * 4. `commitAcceptedTip` after every acceptance.
 *
 * The result is never "settled": the server accepts the tip, and settlement
 * shows later through the receipt status.
 */
import type {
  PreparedTabTip,
  SignTabTipResult,
  StopReason,
  SubmitTipArgs,
  SubmittedTabTip,
} from '@/lib/stellar/v2/tab'
import { tipOutcome } from '@/system/money/tipOutcome'
import type { TabTipHighlight } from './types'

export type TabTipInput = {
  articleId: string
  amountCents: number
  keyId: number
  highlight?: TabTipHighlight | null
}

export type TabTipStep = 'preparing' | 'signing' | 'sending'

export type TabTipOutcome =
  | {
      kind: 'accepted'
      receiptId: string
      amount: string
      writer: string
      /** An earlier identical submit was accepted (a lost response). */
      alreadyAccepted: boolean
    }
  /** Check the code with tipOutcome before treating it as a final refusal. */
  | {
      kind: 'refused'
      code: string
      message: string | null
      earlierRequestId?: string
    }
  /** `signTabTip` refused to sign. Nothing was paid. */
  | { kind: 'stopped'; reason: StopReason; message: string }
  /**
   * The submit never got an answer. The tip may have been accepted; the next
   * prepare shows it (the ledger promotes the signed entry).
   */
  | { kind: 'unconfirmed' }
  /** Prepare could not be reached. Nothing was signed. */
  | { kind: 'unreachable' }

type PrepareArgs = TabTipInput & {
  requestId: string
  replacesRequestId?: string
}
export type ReleasePrepare = (args: {
  requestId: string
  prepareId: string
}) => Promise<boolean>
export type TabTipDeps = {
  releasePrepare?: ReleasePrepare
  prepareTip(args: PrepareArgs): Promise<PreparedTabTip>
  submitTip(args: SubmitTipArgs): Promise<SubmittedTabTip>
  sign(prepared: PreparedTabTip): Promise<SignTabTipResult>
  commit(accepted: SubmittedTabTip): Promise<void>
  newRequestId(): string
  /** Only when the first request id was named to the server before this
   * press: whether a prepare made for it then may be too old to submit. */
  tooOld?(): boolean
  onStep?(step: TabTipStep): void
  sleep?(ms: number): Promise<void>
}

/** Resubmits of the same signed voucher after a network error. */
export const SUBMIT_RESENDS = 3
export const RESEND_BACKOFF_MS = [1_000, 2_000, 4_000] as const
/** Network retries of a prepare (same `requestId`, so it is idempotent). */
export const PREPARE_RESENDS = 2

/** The `code` of a `ConvexError` (its `data`), or null for other errors. */
export function convexErrorCode(
  error: unknown
): { code: string; message: string | null; earlierRequestId?: string } | null {
  if (typeof error !== 'object' || error === null) return null
  let data = (error as { data?: unknown }).data
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch {
      return null
    }
  }
  if (typeof data !== 'object' || data === null) return null
  const { code, message, earlierRequestId } = data as Record<string, unknown>
  if (typeof code !== 'string') return null
  return {
    code,
    message: typeof message === 'string' ? message : null,
    ...(code === 'TAB_TIP_PENDING' && typeof earlierRequestId === 'string'
      ? { earlierRequestId }
      : {}),
  }
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

async function prepareWithResend(
  deps: TabTipDeps,
  args: PrepareArgs,
  sleep: (ms: number) => Promise<void>
): Promise<PreparedTabTip | TabTipOutcome> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await deps.prepareTip(args)
    } catch (error) {
      const refusal = convexErrorCode(error)
      if (refusal) return { kind: 'refused', ...refusal }
      if (attempt >= PREPARE_RESENDS) return { kind: 'unreachable' }
      await sleep(RESEND_BACKOFF_MS[attempt] ?? 4_000)
    }
  }
}

function isOutcome(value: unknown): value is TabTipOutcome {
  return typeof value === 'object' && value !== null && 'kind' in value
}

async function release(
  close: ReleasePrepare | undefined,
  requestId: string,
  prepareId: string
) {
  if (!close) return true
  try {
    return await close({ requestId, prepareId })
  } catch {
    return false
  }
}

/** A refused mutation rolls back its writes. Close the original prepare
 * separately, even on a replay. A competing acceptance wins over a refusal. */
export async function afterSubmitRefusal(
  refusal: { code: string; message: string | null },
  close: ReleasePrepare | undefined,
  requestId: string,
  prepareId: string
): Promise<TabTipOutcome> {
  const { code } = refusal
  if (code === 'TAB_TIP_PENDING' || code === 'TAB_FIRST_TIP_HELD')
    return { kind: 'unconfirmed' }
  if (
    code !== 'TAB_NOT_ACCEPTED' &&
    tipOutcome(code) === 'refused' &&
    !(await release(close, requestId, prepareId))
  )
    return { kind: 'unconfirmed' }
  return { kind: 'refused', ...refusal }
}

export async function runTabTip(
  deps: TabTipDeps,
  input: TabTipInput
): Promise<TabTipOutcome> {
  const sleep = deps.sleep ?? defaultSleep
  let replacesRequestId: string | undefined

  for (;;) {
    deps.onStep?.('preparing')
    const requestId = deps.newRequestId()
    const prepared = await prepareWithResend(
      deps,
      {
        ...input,
        requestId,
        ...(replacesRequestId ? { replacesRequestId } : {}),
      },
      sleep
    )
    // Nothing is signed under this id yet, so replacing it closes the old
    // prepare and makes the new one in one step on the server.
    if (
      deps.tooOld &&
      !replacesRequestId &&
      (isOutcome(prepared)
        ? prepared.kind === 'refused' && prepared.code === 'TAB_PREPARE_EXPIRED'
        : prepared.existing && deps.tooOld())
    ) {
      replacesRequestId = requestId
      continue
    }
    if (isOutcome(prepared)) return prepared

    const close = () =>
      release(deps.releasePrepare, requestId, prepared.prepareId)
    deps.onStep?.('signing')
    const signed = await deps.sign(prepared)
    if (signed.kind === 'retry_prepare') {
      // This can follow key.sign. Another tab may already be submitting.
      if (signed.reason === 'concurrent_update') return { kind: 'unconfirmed' }
      if (replacesRequestId) {
        if (!(await close())) return { kind: 'unconfirmed' }
        return {
          kind: 'refused',
          code: 'TAB_RETRY_EXHAUSTED',
          message: null,
        }
      }
      replacesRequestId = requestId
      continue
    }
    if (signed.kind === 'press_old') {
      if (!(await close())) return { kind: 'unconfirmed' }
      return { kind: 'refused', code: 'TAB_PREPARE_EXPIRED', message: null }
    }
    if (signed.kind === 'stop') {
      if (!(await close())) return { kind: 'unconfirmed' }
      return { kind: 'stopped', reason: signed.reason, message: signed.message }
    }

    deps.onStep?.('sending')
    let accepted: SubmittedTabTip | null = null
    let refusal: { code: string; message: string | null } | null = null
    for (let attempt = 0; ; attempt++) {
      try {
        accepted = await deps.submitTip(signed.submit)
        break
      } catch (error) {
        refusal = convexErrorCode(error)
        if (refusal) break
        // Lost response: resend the same signed voucher (README, "Errors").
        if (attempt >= SUBMIT_RESENDS) return { kind: 'unconfirmed' }
        await sleep(RESEND_BACKOFF_MS[attempt] ?? 4_000)
      }
    }
    if (accepted) {
      try {
        await deps.commit(accepted)
      } catch {
        // LEDGER_CONFLICT: the next signTabTip applies the ledger rule.
      }
      return {
        kind: 'accepted',
        receiptId: accepted.receiptId,
        amount: accepted.receipt.amount,
        writer: accepted.voucher.writer,
        alreadyAccepted: accepted.alreadyAccepted,
      }
    }
    if (!refusal) return { kind: 'unconfirmed' }
    return afterSubmitRefusal(
      refusal,
      deps.releasePrepare,
      requestId,
      prepared.prepareId
    )
  }
}
