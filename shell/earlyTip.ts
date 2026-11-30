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
 * Runs inline in the shell's pre-paint script tag (with its nonce), before
 * the dock is parsed. Plain ES5; never throws. Keep it small.
 */
export const EARLY_TIP_SCRIPT = `(function(){var a="${EARLY_TIP_ATTRIBUTE}",k="${EARLY_TIP_TAKEN_ATTRIBUTE}",p="${EARLY_TIP_PROPERTY}";function clear(){self[p]=null;var b=document.querySelectorAll("["+k+"]");for(var i=0;i<b.length;i++){b[i].removeAttribute(k);b[i].removeAttribute("aria-busy")}}document.addEventListener("click",function(e){var t=e.target,b=t&&t.closest?t.closest("button["+a+"]"):null;if(!b)return;e.preventDefault();e.stopPropagation();if(self[p])return;var c=parseInt(b.getAttribute(a),10);if(!(c>0))return;self[p]={at:Date.now(),cents:c,path:location.pathname};b.setAttribute(k,"");b.setAttribute("aria-busy","true")},true);addEventListener("pagehide",clear);addEventListener("pageshow",function(e){if(e.persisted)clear()})})();`

/** Whether a value is a record the script made. */
function isEarlyTip(value: unknown): value is EarlyTip {
  if (!value || typeof value !== 'object') return false
  const { at, cents, path } = value as Record<string, unknown>
  return (
    typeof at === 'number' &&
    Number.isFinite(at) &&
    at > 0 &&
    typeof cents === 'number' &&
    Number.isInteger(cents) &&
    cents > 0 &&
    typeof path === 'string' &&
    path.startsWith('/')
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
