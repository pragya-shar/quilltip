/**
 * One balance tip from an outbox entry: prepare, sign with this browser's
 * key (no wallet prompt), submit, commit to the local ledger. Built on
 * `runTabTip` (`lib/tab-ui/tip-flow.ts`); this layer adds what survives a
 * reload:
 *
 * - The first prepare uses the entry's `requestId`, so a resumed send
 *   prepares the same tip. If the ledger rule asks for a fresh prepare, the
 *   entry is renamed to the new `requestId` before it is used.
 * - The signed `submitTip` argument is saved on the entry before it is sent;
 *   a resume resubmits exactly that (the server replays its acceptance).
 *
 * The outcome is never "settled": the server accepts, and settlement shows
 * later in the activity list.
 */
import type {
  PreparedTabTip,
  SignTabTipResult,
  SubmitTipArgs,
  SubmittedTabTip,
} from '@/lib/stellar/v2/tab'
import {
  RESEND_BACKOFF_MS,
  SUBMIT_RESENDS,
  convexErrorCode,
  runTabTip,
  type TabTipOutcome,
} from '@/lib/tab-ui/tip-flow'
import type { OutboxEntry, SignBase, SignedSubmit } from './outbox'

export type BalanceTipDeps = {
  prepareTip(args: {
    requestId: string
    articleId: string
    amountCents: number
    keyId: number
    highlight?: OutboxEntry['passage']
  }): Promise<PreparedTabTip>
  submitTip(args: SubmitTipArgs): Promise<SubmittedTabTip>
  sign(prepared: PreparedTabTip): Promise<SignTabTipResult>
  commit(accepted: SubmittedTabTip): Promise<void>
  newRequestId(): string
  /**
   * Persists the signed submit on the entry before it is sent. False (or a
   * throw) when it could not be saved: the submit is then never sent, so a
   * reload never meets a tip that left the device unsaved.
   */
  saveSubmit(requestId: string, submit: SignedSubmit): boolean
  /** The entry now carries another request id (a fresh prepare). */
  renameRequest(from: string, to: string): void
  /**
   * Saves, on the entry, the pair's cumulative before the press's first
   * signature, with its key and writer: every later signature for this
   * press is bounded by it (lib/payments/live/signer.ts). False (or a
   * throw) when it could not be saved: then nothing is signed.
   */
  noteSignBase?(base: SignBase): boolean
  /**
   * After the server refused this request's voucher as expired
   * (`TAB_PREPARE_EXPIRED`): whether the press may prepare once more under
   * a new id. True once, only for a first tip's request from its gift ask
   * (`firstPrepares`). An expired prepare is never accepted, so the new
   * voucher, for the same tip, is still the press's only one that can be.
   */
  renewsExpired?(requestId: string): boolean
  sleep?(ms: number): Promise<void>
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

async function resubmit(
  entry: OutboxEntry & { submit: SignedSubmit },
  deps: BalanceTipDeps
): Promise<TabTipOutcome> {
  const sleep = deps.sleep ?? defaultSleep
  for (let attempt = 0; ; attempt++) {
    try {
      const accepted = await deps.submitTip(entry.submit)
      try {
        await deps.commit(accepted)
      } catch {
        // The next signTabTip applies the ledger rule.
      }
      return {
        kind: 'accepted',
        receiptId: accepted.receiptId,
        amount: accepted.receipt.amount,
        writer: accepted.voucher.writer,
        alreadyAccepted: accepted.alreadyAccepted,
      }
    } catch (error) {
      const refusal = convexErrorCode(error)
      if (refusal) return { kind: 'refused', ...refusal }
      if (attempt >= SUBMIT_RESENDS) return { kind: 'unconfirmed' }
      await sleep(RESEND_BACKOFF_MS[attempt] ?? 4_000)
    }
  }
}

/**
 * The signed submit could not be saved, so it was not sent: nothing left
 * the device. Shaped as a refusal, so the tip flow stops at once.
 */
export const NOT_SENT = 'NOT_SENT'
const notSaved = () =>
  Object.assign(new Error('the signed tip could not be saved'), {
    data: { code: NOT_SENT, message: 'The tip could not be saved.' },
  })

export async function sendBalanceTip(
  entry: OutboxEntry,
  keyId: number,
  deps: BalanceTipDeps
): Promise<TabTipOutcome> {
  if (entry.submit) return resubmit({ ...entry, submit: entry.submit }, deps)
  let current = entry.requestId
  let first = true
  // Once a save failed, this flow sends nothing more: no submit, and no new
  // prepare after the refusal.
  let unsaved = false
  // The voucher whose save last held: its resends are not saved again.
  let lastSaved: unknown = null
  // Once a voucher has gone to the server, no new one is signed for this
  // press: the flow ends with the submit's own answer, or as not known.
  let left = false
  let lastRefusal: { code: string; message: string | null } | null = null
  const run = runTabTip(
    {
      prepareTip: (args) =>
        unsaved ? Promise.reject(notSaved()) : deps.prepareTip(args),
      submitTip: async (args) => {
        // The share link the reader came from goes inside the signed
        // argument, so a resume, a resend or a reconciliation sends the same.
        const submit: SignedSubmit = entry.shareCode
          ? { ...(args as SignedSubmit), shareCode: entry.shareCode }
          : (args as SignedSubmit)
        // A resend of the same voucher is already saved: saving it again
        // could fail after the first submit left, and must not read as
        // "never sent".
        if (args !== lastSaved) {
          let saved = false
          try {
            saved = deps.saveSubmit(current, submit)
          } catch {
            saved = false
          }
          if (!saved) {
            unsaved = true
            throw notSaved()
          }
          lastSaved = args
        }
        left = true
        try {
          return await deps.submitTip(submit)
        } catch (error) {
          lastRefusal = convexErrorCode(error) ?? lastRefusal
          throw error
        }
      },
      sign: deps.sign,
      commit: deps.commit,
      newRequestId: () => {
        if (first || unsaved) {
          first = false
          return current
        }
        // A fresh prepare after a voucher left would sign a second one for
        // the same press: never, except once for a refusal as expired that
        // `renewsExpired` allows.
        const expired =
          (lastRefusal as { code: string } | null)?.code ===
          'TAB_PREPARE_EXPIRED'
        if (left && !(expired && deps.renewsExpired?.(current) === true))
          throw NO_NEW_VOUCHER
        const next = deps.newRequestId()
        deps.renameRequest(current, next)
        current = next
        return next
      },
      sleep: deps.sleep,
    },
    {
      articleId: entry.articleId,
      amountCents: entry.amountCents,
      keyId,
      highlight: entry.passage,
    }
  )
  try {
    return await run
  } catch (error) {
    if (error !== NO_NEW_VOUCHER) throw error
    // The submit's own refusal decides, as for a resend of a saved voucher
    // (the send queue): a confirmed refusal ends it, anything else leaves
    // it not known.
    // Set inside the flow's callbacks, so read it through its declared type.
    const refusal = lastRefusal as {
      code: string
      message: string | null
    } | null
    return refusal
      ? { kind: 'refused', code: refusal.code, message: refusal.message }
      : { kind: 'unconfirmed' }
  }
}

/** Thrown inside the flow when it would sign a second voucher for a press. */
const NO_NEW_VOUCHER = new Error(
  'no new voucher for a press whose voucher left'
)
