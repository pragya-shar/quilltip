/**
 * Under which ids and names a press asks for its tip
 * (`scripts/payments/tip-offers.test.ts`). Pure: no store, no clock.
 *
 * A request id begins with the text of the number that the server had when the
 * id was made, so the server knows an id that an older copy of its data may
 * have lost. A page that does not know the number yet writes `none`, and then
 * the press itself is the id: only for the first id of a press.
 */
import { MOST_NAMES, type GoesOn } from './tipOffers'

/** What a call that can make a tip sends beside the choice. */
export type Under = {
  requestId: string
  /** The other id of the same tip. */
  replacesRequestId?: string
  /** The presses whose tip this one may take over. Sent when empty as well. */
  leftPressId: readonly string[]
  /** The first press of the tip it goes on with. Missing: a tip of its own. */
  firstPressId?: string
}

/**
 * The first ask of a press. `goesOn`: what its button offered as the finger
 * went down, else the entry of the shared list that the page showed then.
 * `text`: of the newest number, null while the page knows none.
 */
export function pressUnder(o: {
  press: string
  goesOn: GoesOn | null
  /** Presses that another entry of the same tip names. */
  more?: readonly string[]
  text: string | null
  uuid: string
}): Under {
  const { press, goesOn, more = [], text, uuid } = o
  if (!goesOn)
    return {
      requestId: text === null ? `none-${press}` : `${text}-${uuid}`,
      leftPressId: [],
    }
  const names = [...new Set([...more, ...goesOn.names])]
  return {
    requestId: goesOn.requestId,
    ...(goesOn.replaces === undefined
      ? {}
      : { replacesRequestId: goesOn.replaces }),
    leftPressId: names.filter((name) => name !== press).slice(0, MOST_NAMES),
    firstPressId: goesOn.first,
  }
}

/** The same press once more, after the server called its tip ended or its id
 * old: under a new id, and still naming what it had taken. */
export const renewedUnder = (
  under: Under,
  text: string,
  uuid: string
): Under => ({
  ...under,
  requestId: `${text}-${uuid}`,
  replacesRequestId: under.requestId,
})

/** What the button goes on with after this press ended with no tip. */
export const goesOnAfter = (
  press: string,
  under: Under,
  madeAt: GoesOn['madeAt']
): GoesOn => ({
  requestId: under.requestId,
  ...(under.replacesRequestId === undefined
    ? {}
    : { replaces: under.replacesRequestId }),
  names: [press, ...under.leftPressId].slice(0, MOST_NAMES),
  first: under.firstPressId ?? press,
  madeAt,
})
