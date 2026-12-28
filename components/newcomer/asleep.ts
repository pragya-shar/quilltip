/** A page whose clock ran on this long between two looks stood still: the
 * phone slept, and what the page had asked may be lost. */
export const STOOD_STILL_MS = 5_000
/** How often the page looks at its clock while it waits. */
const LOOK_EVERY_MS = 1_000

/**
 * Tells a page that waits when it comes back from standing still. A look a
 * second at the clock: a phone that sleeps runs no timer, and the first look
 * after it finds the time gone. The browser's own events would not do: they
 * come in another order in each browser, and none comes for a lid closed over
 * a page.
 *
 * `onWaking` is called at each look from a waking on, until `done()`; `woke()`
 * looks at once, so whatever the page runs first after a sleep knows of it.
 * The clock has to be one that runs on in a sleep. Once it was seen to go
 * back it tells no time gone: `woke()` stays false.
 */
export function watchSleep(
  deps: {
    now: () => number
    after: (ms: number, run: () => void) => () => void
  },
  onWaking: () => void
) {
  let lookedAt = deps.now()
  let wentBack = false
  let waking = false
  const woke = () => {
    const at = deps.now()
    if (at < lookedAt) wentBack = true
    if (at - lookedAt >= STOOD_STILL_MS) waking = true
    lookedAt = at
    return waking && !wentBack
  }
  let stop = () => {}
  const next = () => {
    stop = deps.after(LOOK_EVERY_MS, () => {
      next()
      if (woke()) onWaking()
    })
  }
  next()
  return {
    woke,
    /** This waking was acted on. */
    done: () => {
      waking = false
    },
    close: () => stop(),
  }
}
