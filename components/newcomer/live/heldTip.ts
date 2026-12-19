/**
 * A newcomer's first tip, held by Quilltip (`convex/firstTips.ts`): the page
 * asks for the hold beside the gift's ask, signs its receipt with the device
 * key as soon as it has one, and leaves the acceptance to the server, which
 * accepts it once the gift lands, with or without this page.
 *
 * 1. **Signed as any tip is.** Nothing is held that this browser would not
 *    sign: the press's price, this build's token and the writer the page was
 *    rendered with bound it (`signingBounds`), with the article id derived
 *    for that writer, and `signTabTip` checks the
 *    receipt and writes it ahead in the local ledger before the signature
 *    leaves. A tip the server accepts while the page is closed is then this
 *    browser's own on its next tip.
 * 2. **Any refusal is today's path.** A server without held tips (or with
 *    them off), a refused hold, a signature this browser will not make or the
 *    server refuses: the hold is let go (`firstTips.release`) and null is
 *    answered, so the press goes on as before, in the same press.
 * 3. **One press, one tip.** The hold is under the press's request id. While
 *    it lives the bar sends nothing for it (`heldEnd`); once it ends, the
 *    bar's send under that same id is answered with the acceptance, or
 *    prepared as any tip when the hold failed. The hold's life is counted
 *    on this page's own clock from the moment its answer arrived (the
 *    server says how long it has left): the page never compares its clock
 *    with a server time, so a clock set wrong ends no wait early.
 */
import { api } from '@/convex/_generated/api'
import type { FirstTipRequest } from '@/lib/payments/types'
import {
  buildTokenContractId,
  readPriceMemory,
  signingBounds,
} from '@/lib/payments/signBounds'
import { signTabTip } from '@/lib/stellar/v2/tab/sign-tip'
import type { LocalLedger } from '@/lib/stellar/v2/tab/local-ledger'
import type {
  SessionKeyScope,
  SessionKeyStore,
} from '@/lib/stellar/v2/tab/session-key'
import { receiptLeafHex } from '@/lib/stellar/v2/tab/merkle'
import { bytesToHex } from '@/lib/stellar/v2/tab/bytes'
import { articleId, articleRef } from '@/lib/stellar/v2/ids'
import type { PreparedTabTip } from '@/lib/stellar/v2/tab/voucher'

/** The press's held tip, as the page keeps it while it waits. */
export type HeldFirstTip = {
  holdId: string
  requestId: string
  /** The hold's end on this page's own clock (`Date.now()` or the deps'
   * `now`): its answer's arrival plus the life the server said it had. */
  endsAt: number
  /** The pair and leaf written ahead in the local ledger. */
  writer: string
  leafHash: string
}

/** How a held tip ended for the page. */
export type HeldEnd = 'accepted' | 'failed' | 'ended'

/** A call to the server for the run's reader. Throws on a refusal (with its
 * code) or no answer (none). */
export type HeldCall = (
  kind: 'query' | 'mutation',
  fn: unknown,
  args: Record<string, unknown>
) => Promise<unknown>

export type HeldTipDeps = {
  call: HeldCall
  /** The reader's key scope, read beside the hold. */
  scope: Promise<SessionKeyScope>
  networkPassphrase: string
  keys: SessionKeyStore
  ledger: LocalLedger
  now?: () => number
  /** Waits `ms`, or less when `signal` aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/** `firstTips.hold`'s answer. */
type HoldAnswer = Omit<PreparedTabTip, 'prepareId'> & {
  holdId: string
  status: 'unsigned' | 'held' | 'accepted' | 'failed'
  /** The hold's life left as of the answer, ms. */
  lifeMs: number
}

/** How often the page reads a held tip while it waits: often at first, as
 * the gift usually lands within seconds, then less. */
export const HELD_READ_MS = 1_000
export const HELD_SLOW_READ_MS = 3_000
export const HELD_FAST_READS_FOR_MS = 20_000

const codeOf = (error: unknown): string | null => {
  const data = (error as { data?: unknown } | null)?.data
  const code = (data as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

const sleepFor = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    })
  })

/** Lets the hold go: 'accepted' when Quilltip accepted it first,
 * 'released' when it failed (now or before), 'unknown' with no answer. */
export async function releaseHeld(
  deps: HeldTipDeps,
  held: Pick<HeldFirstTip, 'holdId' | 'writer' | 'leafHash'>
): Promise<'accepted' | 'released' | 'unknown'> {
  let status: unknown
  try {
    status = (
      (await deps.call('mutation', api.firstTips.release, {
        holdId: held.holdId,
      })) as { status?: unknown } | null
    )?.status
  } catch (error) {
    // Not this reader's, or not there: nothing of it can be accepted.
    if (codeOf(error) === 'HOLD_NOT_FOUND') status = 'failed'
    else return 'unknown'
  }
  if (status === 'accepted') return 'accepted'
  if (status !== 'failed') return 'unknown'
  // Never accepted now: its leaf, written ahead, is never promoted.
  await deps.scope
    .then((scope) =>
      deps.ledger.forgetPending(scope, 0, held.writer, held.holdId, {
        seq: 1,
        leafHash: held.leafHash,
      })
    )
    .catch(() => {})
  return 'released'
}

/** Lets go of a hold whose answer never came, read by its request id. */
async function releaseLost(deps: HeldTipDeps, requestId: string) {
  const found = (await deps
    .call('query', api.firstTips.state, { requestId })
    .catch(() => null)) as { holdId?: unknown; status?: unknown } | null
  if (typeof found?.holdId !== 'string' || found.status !== 'unsigned') return
  await deps
    .call('mutation', api.firstTips.release, { holdId: found.holdId })
    .catch(() => null)
}

/**
 * Asks for the press's held tip and signs it. Null when there is none: the
 * press then goes on as before. `mine`: whether the run that asked still
 * goes on (nothing is asked or signed after it ends).
 */
export async function holdFirstTip(
  deps: HeldTipDeps,
  input: {
    tip: Omit<FirstTipRequest, 'prepared'>
    devicePublicKey: string
    extractable: boolean
    priceUsd: number | null
    payTo: string | null
    mine: () => boolean
    /** The hold answered with a life: told before anything is signed, so
     * a reload from then on reads the hold from the server first, even
     * while the signature is on its way or its answer is lost. */
    onHold?: (held: { requestId: string; endsAt: number }) => void
  }
): Promise<HeldFirstTip | null> {
  const now = deps.now ?? Date.now
  const { tip } = input
  // With no price or writer to bound it, nothing is held: this browser
  // would not sign it.
  const token = buildTokenContractId()
  if (!input.priceUsd || !input.payTo || !token || !input.mine()) return null
  let held: HoldAnswer
  try {
    held = (await deps.call('mutation', api.firstTips.hold, {
      devicePublicKey: input.devicePublicKey,
      extractable: input.extractable,
      requestId: tip.requestId,
      articleId: tip.articleId,
      amountCents: tip.amountCents,
      highlight: tip.highlight,
    })) as HoldAnswer
  } catch (error) {
    // Refused, or not on this server: as before. No answer: the hold may
    // be there, unsigned; it is let go, so the press's own send is never
    // refused for it.
    if (codeOf(error) === null) await releaseLost(deps, input.tip.requestId)
    return null
  }
  // Counted from here, on this page's clock.
  const answeredAt = now()
  const prepared: PreparedTabTip = { ...held, prepareId: held.holdId }
  let leafHash: string
  try {
    leafHash = receiptLeafHex(held.receipt)
  } catch {
    leafHash = ''
  }
  const ref: HeldFirstTip = {
    holdId: held.holdId,
    requestId: tip.requestId,
    endsAt:
      typeof held.lifeMs === 'number' && held.lifeMs > 0
        ? answeredAt + held.lifeMs
        : answeredAt,
    writer: held.writer,
    leafHash,
  }
  const live =
    held.status === 'unsigned' ||
    held.status === 'held' ||
    held.status === 'accepted'
  if (live && ref.endsAt > answeredAt && input.mine())
    input.onHold?.({ requestId: ref.requestId, endsAt: ref.endsAt })
  // The same press asked again: its signature is with the server already.
  if (held.status === 'held' || held.status === 'accepted') return ref
  if (held.status !== 'unsigned') return null
  const letGo = async () => {
    await releaseHeld(deps, ref)
    return null
  }
  // No receipt this page can write ahead, or no life said: not signed.
  if (!leafHash || ref.endsAt <= answeredAt || !input.mine()) return letGo()
  const scope = await deps.scope.catch(() => null)
  if (!scope) return letGo()
  // This browser's bounds, as for any tip: the press's price, checked
  // against what it remembers, this build's token and the page's writer.
  const bounds = signingBounds(
    {
      amountCents: tip.amountCents,
      priceUsd: input.priceUsd,
      priceToken: token,
      payTo: input.payTo,
    },
    { tokenContractId: token },
    readPriceMemory(scope.readerAddress),
    now()
  )
  if ('refused' in bounds) return letGo()
  // The receipt's article, as Core derives it for the page's writer.
  let article: string
  try {
    article = bytesToHex(articleId(bounds.writer, articleRef(tip.articleId)))
  } catch {
    return letGo()
  }
  const key = await deps.keys
    .getByPublicKey(scope, input.devicePublicKey)
    .catch(() => null)
  if (!key) return letGo()
  let signed: Awaited<ReturnType<typeof signTabTip>>
  try {
    signed = await signTabTip(prepared, {
      // The device key the gift registers as key 0: not bound here yet.
      keys: { ...deps.keys, get: async () => key },
      ledger: deps.ledger,
      networkPassphrase: deps.networkPassphrase,
      tabContractId: scope.tabContractId,
      readerAddress: scope.readerAddress,
      maxAmount: bounds.maxAmount,
      minAmount: bounds.minAmount,
      writer: bounds.writer,
      keyId: 0,
      articleId: article,
    })
  } catch {
    return letGo()
  }
  if (signed.kind !== 'signed' || !input.mine()) return letGo()
  try {
    await deps.call('mutation', api.firstTips.sign, {
      holdId: held.holdId,
      signature: signed.submit.signature,
    })
  } catch (error) {
    // Refused: let go, as before. No answer: it may be signed; the wait
    // reads it (`heldEnd`), and lets go of one left unsigned.
    if (codeOf(error) !== null) return letGo()
  }
  return ref
}

/**
 * Waits for the held tip to end: accepted, or failed (never accepted), as
 * the server reads it; or 'ended' once its life has passed on this page's
 * own count (`endsAt`), or the run ends (`signal`). A hold the server still reads unsigned is not
 * signed by this page any more: it is let go.
 */
export async function heldEnd(
  deps: HeldTipDeps,
  held: HeldFirstTip,
  signal?: AbortSignal
): Promise<HeldEnd> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? sleepFor
  const start = now()
  for (;;) {
    if (signal?.aborted || now() > held.endsAt) return 'ended'
    let state: { status?: unknown } | null | undefined
    try {
      state = (await deps.call('query', api.firstTips.state, {
        requestId: held.requestId,
      })) as { status?: unknown } | null
    } catch {
      // No answer: read again.
      state = undefined
    }
    if (state === null || state?.status === 'failed') return 'failed'
    if (state?.status === 'accepted') return 'accepted'
    if (state?.status === 'unsigned') {
      const after = await releaseHeld(deps, held)
      if (after === 'accepted') return 'accepted'
      if (after === 'released') return 'failed'
    }
    if (signal?.aborted || now() > held.endsAt) return 'ended'
    const step =
      now() - start < HELD_FAST_READS_FOR_MS ? HELD_READ_MS : HELD_SLOW_READ_MS
    await sleep(Math.max(0, Math.min(step, held.endsAt + 1 - now())), signal)
  }
}
