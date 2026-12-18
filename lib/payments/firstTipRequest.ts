/**
 * A first tip's request from its gift ask (`FirstTipRequest`): whether a
 * send is that same tip, and its prepare, handed to that send's first
 * prepare once. Pure, so the rules are unit-tested
 * (`scripts/payments/first-tip-request.test.ts`).
 *
 * Rules:
 *
 * 1. **The same tip only.** A send takes the request's id only when its
 *    article, amount and passage equal the fields the gift ask sent. Any
 *    difference gets a new id: the server's prepare for the request id
 *    holds the ask's fields, so another tip under that id would be
 *    prepared as the ask's tip, not the one shown.
 * 2. **Once, for its id and key.** The prepare is given to the first
 *    prepare of that request id with the granted key, and then dropped.
 *    Any other prepare (another id, another key, a second prepare of the
 *    same id) asks the server (`tabs.prepareTip`), which answers the same
 *    request id with the same prepare.
 * 3. **Only while its prepare lasts.** The server's prepare for the id can
 *    be submitted for 5 minutes from when it was made, which is after the
 *    request was made (`madeAt`). A send more than `FIRST_TIP_FOR_MS`
 *    after that gets a new id and prepares as usual, so a late tip is
 *    never refused as expired, an id that cannot be prepared again.
 * 4. **Nothing else changes.** The signer checks the prepare as it checks
 *    any other, and `tabs.submitTip` is still the only acceptance.
 */
import type { PreparedTabTip } from '@/lib/stellar/v2/tab/voucher'
import type { Cents, FirstTipRequest, PassageRef, TipTarget } from './types'

const samePassage = (a: PassageRef | null, b: PassageRef | null) =>
  a === null || b === null
    ? a === b
    : a.text === b.text &&
      a.startOffset === b.startOffset &&
      a.endOffset === b.endOffset &&
      a.startContainerPath === b.startContainerPath &&
      a.endContainerPath === b.endContainerPath

/**
 * How long after its request was made a first tip still sends under it:
 * the server's prepare lasts 5 minutes from a later moment, and this
 * leaves a minute of them to sign and submit.
 */
export const FIRST_TIP_FOR_MS = 4 * 60_000

/**
 * The gift ask's request, when a send of `cents` for `target` at `now`
 * (the page's `performance.now()`) is its own tip and its prepare is still
 * good; null otherwise.
 */
export function firstTipFor(
  first: FirstTipRequest,
  target: TipTarget,
  cents: Cents,
  now: number
): FirstTipRequest | null {
  const age = now - first.madeAt
  return age >= 0 &&
    age < FIRST_TIP_FOR_MS &&
    sameFirstTip(first, target, cents)
    ? first
    : null
}

/** Whether a send of `cents` for `target` is the gift ask's own tip. */
export function sameFirstTip(
  first: FirstTipRequest,
  target: TipTarget,
  cents: Cents
): boolean {
  return (
    first.articleId === target.articleId &&
    first.amountCents === cents &&
    samePassage(
      first.highlight,
      target.kind === 'passage' ? target.passage : null
    )
  )
}

/** The prepares a page holds from gift asks, each for one first prepare. */
export function firstPrepares() {
  const held = new Map<string, PreparedTabTip>()
  return {
    offer(requestId: string, prepared: PreparedTabTip) {
      held.set(requestId, prepared)
    },
    /** The prepare for this request id and key, once; null otherwise. */
    take(args: { requestId: string; keyId: number }): PreparedTabTip | null {
      const prepared = held.get(args.requestId)
      if (!prepared) return null
      held.delete(args.requestId)
      return prepared.keyId === args.keyId ? prepared : null
    },
  }
}
