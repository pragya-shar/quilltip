import {
  EARLY_TIP_ATTRIBUTE,
  EARLY_TIP_LIMIT_MS,
  EARLY_TIP_MAX_CENTS,
  EARLY_TIP_PROPERTY,
  EARLY_TIP_STORE,
  EARLY_TIP_TAKEN_ATTRIBUTE,
} from './earlyTipShared'

// The inline script of shell/earlyTip.ts, on its own: only the server
// layout (app/(app)/layout.tsx) puts it in the page, so the string never
// ships in the client's JavaScript, where the tip bar's takeEarlyTip()
// is all that is needed.

/**
 * Runs inline in the shell's pre-paint script tag (with its nonce), before
 * the dock is parsed. Plain ES5; never throws. Keep it small.
 * - It acts only on a button that states an amount (digits only, at most
 *   `EARLY_TIP_MAX_CENTS`) and is not marked unavailable (`aria-disabled`);
 *   any other click goes on as it would.
 * - It holds one press at a time: a second within the limit goes no
 *   further, so taps do not stack.
 * - At the limit it gives back only its own press's look.
 * - It records the press on the page's own clock too (`made`): the event's
 *   time, or the handler's where that is earlier (an engine whose event
 *   time is not on the page's clock gives a later one). A pointer's click
 *   (`detail` above 0) is no later than the last pointer up: Safari on iOS
 *   gives a click the time the page handled it, which on a busy page is
 *   long after the finger (system/pressGuard.ts `pressedAt` does the same
 *   for the bar's own presses). A keyboard's click keeps its own time.
 * - It keeps the text of the tips with no answer yet as it was at the press
 *   (`stood`), in the record alone. A browser that refuses the read leaves it
 *   out, and that press is never sent.
 */
export const EARLY_TIP_SCRIPT = `(function(){var a="${EARLY_TIP_ATTRIBUTE}",k="${EARLY_TIP_TAKEN_ATTRIBUTE}",p="${EARLY_TIP_PROPERTY}",L=${EARLY_TIP_LIMIT_MS},M=${EARLY_TIP_MAX_CENTS},u;function look(b){b.removeAttribute(k);b.removeAttribute("aria-busy")}function clear(){self[p]=null;var b=document.querySelectorAll("["+k+"]");for(var i=0;i<b.length;i++)look(b[i])}addEventListener("pointerup",function(e){u=e.timeStamp},true);document.addEventListener("click",function(e){var t=e.target,b=t&&t.closest?t.closest("button["+a+"]"):null;if(!b||b.getAttribute("aria-disabled")==="true")return;var v=b.getAttribute(a)||"";if(!/^[1-9][0-9]{0,6}$/.test(v))return;var c=+v;if(c>M)return;e.preventDefault();e.stopPropagation();var r=self[p];if(r&&Date.now()-r.at<L)return;var n={at:Date.now(),made:Math.min(e.timeStamp,performance.now(),e.detail>0&&u?u:1/0),cents:c,path:location.pathname};try{n.stood=localStorage.getItem("${EARLY_TIP_STORE}")||""}catch(x){}self[p]=n;b.setAttribute(k,"");b.setAttribute("aria-busy","true");setTimeout(function(){if(self[p]===n)look(b)},L)},true);addEventListener("pagehide",clear);addEventListener("pageshow",function(e){if(e.persisted)clear()})})();`
