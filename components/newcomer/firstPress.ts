/**
 * The press of a first tip, as its gift ask and its save name it
 * (`scripts/newcomer/first-press.test.ts`). The ids and names are those of any
 * other press (`beginPress`): one that goes on with a tip that was asked for
 * before says so, and the server finds what became of that one.
 *
 * - **It never names a number.** It waited: for a passkey, an account, its
 *   gift. Another tip that is open as the server answers stops it, and one
 *   that came since the finger went down.
 * - **A saved tip has an id of its own.** The server gives an id to one kind of
 *   tip alone, so it takes the place of the one that was asked for before.
 */
import { beginPress, type AcceptedBefore } from '@/lib/payments/pressRule'
import { leftTips, type LeftChoice } from '@/lib/payments/leftTips'
import { tipNumber } from '@/lib/payments/tipNumber'
import type { FirstTipRequest, RequestClocks } from '@/lib/payments/types'

/** The request of one press, with the press that it names. */
export type FirstPress = Omit<FirstTipRequest, 'prepared' | 'press'> &
  Required<Pick<FirstTipRequest, 'press'>>

/** `pair`: the reader's session as the payments store names it, null while it
 * is not read. `down`: both clocks as the finger went down. */
export function firstPress(
  pair: string | null,
  choice: LeftChoice,
  down: RequestClocks
): FirstPress {
  const begun = beginPress(pair, choice, { down, seen: null, waited: true })
  const { id, names, first, madeAt } = begun.press
  return {
    requestId: begun.requestId,
    ...choice,
    madeAt,
    press: { id, names, ...(first === undefined ? {} : { first }) },
    ...(begun.replacesRequestId === undefined
      ? {}
      : { replaces: begun.replacesRequestId }),
  }
}

/** An id for this press. With no number known the press itself is the id, so
 * only for the first one it has. */
const idOf = (pair: string | null, press: string) => {
  const text = tipNumber.text(pair)
  return text === null ? `none-${press}` : `${text}-${crypto.randomUUID()}`
}

/** The press that saves its tip. `lapsed`: the one it was fixed for before,
 * which nobody signed in its minutes. */
export function savePress(
  pair: string | null,
  choice: LeftChoice,
  down: RequestClocks,
  lapsed?: FirstPress
): FirstPress {
  const asked = firstPress(pair, choice, down)
  const before = lapsed ?? (asked.press.first === undefined ? null : asked)
  if (!before) return asked
  const { id, names } = asked.press
  return {
    ...asked,
    requestId: idOf(pair, id),
    replaces: before.requestId,
    press: { id, names, first: before.press.first ?? before.press.id },
  }
}

/** The same press once more, after the server called its id an old one and
 * said the present number. */
export function underNumber(
  pair: string | null,
  press: FirstPress,
  present: string
): FirstPress {
  if (pair) tipNumber.refused(pair, null, present)
  return {
    ...press,
    requestId: `${present.split(':')[0]}-${crypto.randomUUID()}`,
    replaces: press.requestId,
  }
}

/** What a call that can make this tip says of its press. A request of an
 * earlier release names none. */
export const pressNames = ({
  press,
  replaces,
}: Pick<FirstTipRequest, 'press' | 'replaces'>) =>
  press
    ? {
        pressId: press.id,
        ...(press.first === undefined ? {} : { firstPressId: press.first }),
        ...(replaces === undefined ? {} : { replacesRequestId: replaces }),
      }
    : {}

/** The server says that this tip was accepted before: nothing goes on with it
 * any more, here or in another tab. */
export function wasAccepted(
  pair: string | null,
  { requestId, replaces, press }: FirstPress,
  answer: AcceptedBefore
) {
  if (pair && answer.revision) tipNumber.stepped(pair, answer.revision)
  leftTips.mark(
    [
      answer.requestId,
      requestId,
      ...(replaces === undefined ? [] : [replaces]),
    ],
    [press.first ?? press.id]
  )
}
