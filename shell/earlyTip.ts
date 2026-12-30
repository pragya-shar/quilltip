/**
 * A tip pressed before the page scripts run.
 *
 * The browser paints the dock's tip button from the server HTML before
 * React attaches its handler. A press in that window reached nothing: it
 * was lost in silence. A small inline script (`EARLY_TIP_SCRIPT`, shell/earlyTipScript.ts, in the
 * shell's pre-paint script tag) catches that press on a button that carries
 * `data-early-tip` (the amount it states, in cents), keeps one record of it
 * on `window` (`EARLY_TIP_PROPERTY`; never storage), and shows the button
 * pressed from that moment, so a second tap does not stack.
 *
 * Once the tip bar has mounted, it takes the record once (`takeEarlyTip`)
 * and hands it to its own early-press path, where every guard of a press
 * applies: the same reader and session, the same article and amount, and
 * the early-press limit counted from the real press time. The bar then
 * stops rendering `data-early-tip`, so from there the press is React's.
 *
 * The record is cleared when the page is hidden or left, and when a page
 * comes back from the back-forward cache: a press is never replayed.
 */

// The names and limits the inline script (shell/earlyTipScript.ts) and
// takeEarlyTip below share, from one module.
import {
  EARLY_TIP_ATTRIBUTE,
  EARLY_TIP_DOWN_PROPERTY,
  EARLY_TIP_MAX_CENTS,
  EARLY_TIP_PROPERTY,
  EARLY_TIP_TAKEN_ATTRIBUTE,
  type EarlyTip,
} from './earlyTipShared'

export {
  EARLY_TIP_ATTRIBUTE,
  EARLY_TIP_DOWN_PROPERTY,
  EARLY_TIP_LIMIT_MS,
  EARLY_TIP_MAX_CENTS,
  EARLY_TIP_PROPERTY,
  EARLY_TIP_STORE,
  EARLY_TIP_TAKEN_ATTRIBUTE,
  type EarlyTip,
} from './earlyTipShared'

/** Whether `path` is exactly a pathname of this origin: no query, no
 * hash, no other host. */
function isOwnPathname(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//')) return false
  if (typeof location === 'undefined') return false
  try {
    const url = new URL(path, location.origin)
    return url.origin === location.origin && url.pathname === path
  } catch {
    return false
  }
}

/** The press on the page's own clock, as the script recorded it: null
 * when it is no number, below zero, or ahead of the clock now. */
function madeOf(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (typeof performance === 'undefined') return null
  return value >= 0 && value <= performance.now() ? value : null
}

/** Whether a time on the wall clock is one of this document: a number, not
 * ahead of now and not before the page began. */
function isOfThisPage(at: unknown): at is number {
  const pageStart =
    typeof performance === 'undefined' ? 0 : performance.timeOrigin
  return (
    typeof at === 'number' &&
    Number.isFinite(at) &&
    at <= Date.now() &&
    at >= Math.floor(pageStart)
  )
}

/** Whether a value is a record the script made, in this document, now.
 * Its time on the page's clock is read apart (`madeOf`), and so is what
 * stood in the list of tips at its two ends. */
function isEarlyTip(
  value: unknown
): value is Omit<EarlyTip, 'made' | 'steady' | 'stood' | 'down'> {
  if (!value || typeof value !== 'object') return false
  const { at, cents, path } = value as Record<string, unknown>
  return (
    isOfThisPage(at) &&
    typeof cents === 'number' &&
    Number.isSafeInteger(cents) &&
    cents > 0 &&
    cents <= EARLY_TIP_MAX_CENTS &&
    typeof path === 'string' &&
    isOwnPathname(path)
  )
}

/**
 * The press made before the scripts ran, once: the record is cleared, and so
 * is the button's pressed look, whatever the record held. The buttons lose
 * `data-early-tip` at once too, so from this call every press is the bar's
 * own (the bar no longer renders the attribute either). Null when there is
 * none, or when it is not a record the script made. A record with no time
 * on the page's clock is given with `made: null`, and one without the text of
 * the tips that had no answer with `stood: null`: the bar sends nothing for
 * it and says so.
 */
export function takeEarlyTip(
  target: Record<string, unknown> = globalThis as unknown as Record<
    string,
    unknown
  >,
  root: Pick<Document, 'querySelectorAll'> | null = typeof document ===
  'undefined'
    ? null
    : document
): EarlyTip | null {
  const recorded = target[EARLY_TIP_PROPERTY]
  target[EARLY_TIP_PROPERTY] = null
  root?.querySelectorAll(`[${EARLY_TIP_TAKEN_ATTRIBUTE}]`).forEach((button) => {
    button.removeAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)
    button.removeAttribute('aria-busy')
  })
  root
    ?.querySelectorAll(`[${EARLY_TIP_ATTRIBUTE}]`)
    .forEach((button) => button.removeAttribute(EARLY_TIP_ATTRIBUTE))
  if (!isEarlyTip(recorded)) return null
  const { at, cents, path } = recorded
  const { made, steady, stood, down } = recorded as {
    made?: unknown
    steady?: unknown
    stood?: unknown
    down?: unknown
  }
  return {
    at,
    made: madeOf(made),
    steady: madeOf(steady),
    cents,
    path,
    stood: typeof stood === 'string' ? stood : null,
    down: typeof down === 'string' ? down : null,
  }
}

/**
 * For a click on `button` that the bar handles but whose finger or key went
 * down before the bar's code was there: what the script kept of that
 * beginning (`EARLY_TIP_DOWN_PROPERTY`), once. `pointer`: whether the click
 * is a pointer's (`detail` above 0); it takes a finger's beginning, and a
 * click with no pointer takes a key's. Undefined when the script saw no such
 * beginning on this button.
 * - `stood`: the text of the tips with no answer as it went down; null where
 *   the browser refused that read.
 * - `at`: when it went down, on the wall clock; null where what the script
 *   kept is no time of this page.
 * - `steady`: the same moment on the page's own clock; null likewise. Where
 *   both are null, the click's own time stands for the beginning.
 */
export function takeEarlyDown(
  button: Element | null,
  pointer: boolean,
  target: Record<string, unknown> = globalThis as unknown as Record<
    string,
    unknown
  >
):
  | { stood: string | null; at: number | null; steady: number | null }
  | undefined {
  const began = target[EARLY_TIP_DOWN_PROPERTY]
  target[EARLY_TIP_DOWN_PROPERTY] = null
  if (
    !Array.isArray(began) ||
    !button ||
    began[0] !== button ||
    began[2] !== pointer
  )
    return undefined
  return {
    stood: typeof began[1] === 'string' ? began[1] : null,
    at: isOfThisPage(began[3]) ? began[3] : null,
    steady: madeOf(began[4]),
  }
}
