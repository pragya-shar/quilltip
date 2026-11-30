/**
 * A tip pressed before the page scripts run.
 *
 * The browser paints the dock's tip button from the server HTML before
 * React attaches its handler. A press in that window reached nothing: it
 * was lost in silence. A small inline script (`EARLY_TIP_SCRIPT`, in the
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

/** On the tip button while a press made before the scripts can be held:
 * the amount the button states, in cents. */
export const EARLY_TIP_ATTRIBUTE = 'data-early-tip'

/** On the tip button while such a press is held. */
export const EARLY_TIP_TAKEN_ATTRIBUTE = 'data-early-taken'

/** The window property that keeps the record until the bar takes it. */
export const EARLY_TIP_PROPERTY = '__qtEarlyTip'

/** A tip pressed before the scripts ran: when (ms since the epoch), the
 * amount the button stated (cents) and the page it was pressed on. */
export type EarlyTip = { at: number; cents: number; path: string }

/**
 * How long the button stays pressed for a held press: the tip bar's own
 * limit for an early press (hooks/read/useEarlyPress EARLY_PRESS_LIMIT_MS,
 * held equal by a test). Past it the script gives the button back as it
 * was: no pressed look and no busy state, as nothing is on its way. The
 * record stays, so a bar that mounts later still says nothing was sent; a
 * new press then replaces it.
 */
export const EARLY_TIP_LIMIT_MS = 3000

/**
 * The largest amount a held press can state, in cents: the server's own
 * ceiling for one tip (convex/lib/chain/tabLedger MAX_TIP_CENTS). The bar's
 * amount check, against what it would send, still decides.
 */
export const EARLY_TIP_MAX_CENTS = 1_000_000

/**
 * Runs inline in the shell's pre-paint script tag (with its nonce), before
 * the dock is parsed. Plain ES5; never throws. Keep it small.
 * - It acts only on a button that states an amount (digits only, at most
 *   `EARLY_TIP_MAX_CENTS`) and is not marked unavailable (`aria-disabled`);
 *   any other click goes on as it would.
 * - It holds one press at a time: a second within the limit goes no
 *   further, so taps do not stack.
 * - At the limit it gives back only its own press's look.
 */
export const EARLY_TIP_SCRIPT = `(function(){var a="${EARLY_TIP_ATTRIBUTE}",k="${EARLY_TIP_TAKEN_ATTRIBUTE}",p="${EARLY_TIP_PROPERTY}",L=${EARLY_TIP_LIMIT_MS},M=${EARLY_TIP_MAX_CENTS};function look(b){b.removeAttribute(k);b.removeAttribute("aria-busy")}function clear(){self[p]=null;var b=document.querySelectorAll("["+k+"]");for(var i=0;i<b.length;i++)look(b[i])}document.addEventListener("click",function(e){var t=e.target,b=t&&t.closest?t.closest("button["+a+"]"):null;if(!b||b.getAttribute("aria-disabled")==="true")return;var v=b.getAttribute(a)||"";if(!/^[1-9][0-9]{0,6}$/.test(v))return;var c=+v;if(c>M)return;e.preventDefault();e.stopPropagation();var r=self[p];if(r&&Date.now()-r.at<L)return;var n={at:Date.now(),cents:c,path:location.pathname};self[p]=n;b.setAttribute(k,"");b.setAttribute("aria-busy","true");setTimeout(function(){if(self[p]===n)look(b)},L)},true);addEventListener("pagehide",clear);addEventListener("pageshow",function(e){if(e.persisted)clear()})})();`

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

/** Whether a value is a record the script made, in this document, now. */
function isEarlyTip(value: unknown): value is EarlyTip {
  if (!value || typeof value !== 'object') return false
  const { at, cents, path } = value as Record<string, unknown>
  const pageStart =
    typeof performance === 'undefined' ? 0 : performance.timeOrigin
  return (
    typeof at === 'number' &&
    Number.isFinite(at) &&
    at <= Date.now() &&
    at >= Math.floor(pageStart) &&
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
 * none, or when it is not a record the script made.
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
  return isEarlyTip(recorded) ? recorded : null
}
