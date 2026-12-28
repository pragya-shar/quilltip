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
  afterSubmitRefusal,
  convexErrorCode,
  runTabTip,
  type TabTipOutcome,
  type ReleasePrepare,
} from '@/lib/tab-ui/tip-flow'
import type { OutboxEntry, SignBase, SignedSubmit } from './outbox'

export type BalanceTipDeps = {
  releasePrepare?: ReleasePrepare
  prepareTip(args: {
    requestId: string
    replacesRequestId?: string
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
      if (refusal?.code === NOT_SENT) return { kind: 'unconfirmed' }
      if (refusal)
        return afterSubmitRefusal(
          refusal,
          deps.releasePrepare,
          entry.requestId,
          entry.submit.prepareId
        )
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
  // A resend reuses the saved voucher even if storage is no longer writable.
  let lastSaved: unknown = null
  return runTabTip(
    {
      prepareTip: (args) =>
        deps.prepareTip({
          ...(entry.replacesRequestId
            ? { replacesRequestId: entry.replacesRequestId }
            : {}),
          ...args,
        }),
      releasePrepare: deps.releasePrepare,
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
          if (!saved) throw notSaved()
          lastSaved = args
        }
        return deps.submitTip(submit)
      },
      sign: deps.sign,
      commit: deps.commit,
      // A first tip's request that its gift ask named before this press.
      ...(entry.freshUntil !== undefined
        ? { tooOld: () => Date.now() >= entry.freshUntil! }
        : {}),
      newRequestId: () => {
        if (first) {
          first = false
          return current
        }
        // Only a mismatch before signing reaches a second prepare.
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
}
