/**
 * The press on the touch offer ("Keep these words"), with one owner (#751).
 *
 * Some browsers empty the native selection when the offer is pressed. While
 * the press lasts, the reader's selection reads (the follower, its frame, the
 * touch branch of the editor's selection update, the long press's deferred
 * frame) must not withdraw the offer, or the tap on it does nothing.
 *
 * The press begins on the offer's pointerdown. It ends on any pointerup or
 * pointercancel at the document, with a grace for the click and a selection
 * cleared on the release. A new press in the article resets it, and so does
 * the offer's click. Whatever happens, it expires by itself: a press with no
 * release by age, a released press by the grace after its release. No event
 * can leave it on.
 *
 * No React and no DOM: callers pass the time (`performance.now()`).
 */

/**
 * How long a press with no release holds the guard. It must outlast the late
 * reads the press can meet: the follower's frame after the selection change
 * the press causes, and the long press's deferred frame, both waiting on a
 * main thread that a slow phone or a parsing chunk can hold for a second or
 * more. A finger that rests longer and then lifts still gets the grace after
 * its release.
 */
export const OFFER_PRESS_MAX_MS = 2000

/**
 * How long the guard holds after the release, however long the press was:
 * the click follows it, and some browsers empty the selection on the release
 * instead of the press.
 */
export const OFFER_PRESS_GRACE_MS = 500

export type OfferPress = {
  /** The offer is pressed. */
  begin(now: number): void
  /** A pointer was released or cancelled anywhere in the document. */
  end(now: number): void
  /** The press is over: the offer was clicked, or the article was pressed. */
  reset(): void
  /** Whether the press still guards the offer at `now`. */
  active(now: number): boolean
}

export function createOfferPress(): OfferPress {
  let began: number | null = null
  let ended: number | null = null
  return {
    begin(now) {
      began = now
      ended = null
    },
    end(now) {
      if (began !== null && ended === null) ended = now
    },
    reset() {
      began = null
      ended = null
    },
    active(now) {
      if (began === null) return false
      if (ended === null) return now - began < OFFER_PRESS_MAX_MS
      return now - ended < OFFER_PRESS_GRACE_MS
    },
  }
}
