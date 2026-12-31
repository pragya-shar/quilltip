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
 * 3. **Never signed when it may be too old.** The server's prepare for the
 *    id can be submitted for 5 minutes from when it was made, which is after
 *    the request was made (`madeAt`). A send more than `FIRST_TIP_FOR_MS`
 *    after that, by the larger of the steady and the wall clock's ages,
 *    still goes under the id, so the server never holds two: it takes no
 *    prepare from the ask, and one the server made before is made again
 *    before anything is signed (`freshForMs`, lib/tab-ui/tip-flow.ts).
 *    Once a signed voucher leaves the device, a server refusal ends that
 *    authorization.
 * 4. **Nothing else changes.** The signer checks the prepare as it checks
 *    any other, and `tabs.submitTip` is still the only acceptance.
 */
import type {
  Cents,
  FirstPrepared,
  FirstTipRequest,
  PassageRef,
  RequestClocks,
  TipTarget,
} from './types'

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
 * Whether a press made at `pressedAt` is too old to send, save or sign
 * anything by itself: from FIRST_TIP_FOR_MS on. Both by the wall clock, which
 * runs on while the phone sleeps; a page's timers sleep with it, so no limit
 * set by one says this. A press that lies ahead of the clock (it was set back)
 * has no age, and counts as old.
 */
export const pressTooOld = (pressedAt: number, now: number): boolean =>
  !(now >= pressedAt && now - pressedAt < FIRST_TIP_FOR_MS)

/** The two clocks now, as `FirstTipRequest.madeAt` holds them. */
export const clocksNow = (): RequestClocks & { steady: number } => ({
  steady: performance.now(),
  wall: Date.now(),
})

/**
 * How long from `now` a prepare the server made for this request can still
 * be signed; 0 when it may be too old. The larger of both clocks' ages
 * counts. A steady clock that ran on from another page says nothing: the
 * wall clock alone then decides, and one set back past the request is 0.
 */
export function freshForMs(
  first: Pick<FirstTipRequest, 'madeAt'>,
  now: RequestClocks
): number {
  const wall = now.wall - first.madeAt.wall
  const steady =
    first.madeAt.steady === null || now.steady === null
      ? null
      : now.steady - first.madeAt.steady
  if (steady === null ? wall < 0 : steady < 0) return 0
  return Math.max(0, FIRST_TIP_FOR_MS - Math.max(steady ?? 0, wall))
}

/**
 * The gift ask's request, when a send of `cents` for `target` at `now` is
 * its own tip, without a prepare that may be too old; null otherwise.
 */
export function firstTipFor(
  first: FirstTipRequest,
  target: TipTarget,
  cents: Cents,
  now: RequestClocks
): FirstTipRequest | null {
  if (!sameFirstTip(first, target, cents)) return null
  if (!first.prepared || freshForMs(first, now) > 0) return first
  const { prepared: _old, ...request } = first
  return request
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

/**
 * The gift asks' requests a page sends under, with the prepares it holds
 * from them, each for one first prepare.
 */
export function firstPrepares() {
  const held = new Map<string, FirstPrepared>()
  return {
    /** A send goes under this request, with the prepare of its gift ask if
     * any. One that says nothing of the reader's other tips proves nothing
     * for this press: the server is asked. */
    offer(requestId: string, prepared?: FirstPrepared) {
      if (
        prepared?.revision ||
        (prepared?.sameSavedTip && prepared.stoppedRevision)
      ) {
        held.set(requestId, prepared)
      } else held.delete(requestId)
    },
    /** The prepare for this request id and key, once; null otherwise. */
    take(args: { requestId: string; keyId: number }): FirstPrepared | null {
      const prepared = held.get(args.requestId)
      if (!prepared) return null
      held.delete(args.requestId)
      return prepared.keyId === args.keyId ? prepared : null
    },
  }
}
