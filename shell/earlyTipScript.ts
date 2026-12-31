import {
  EARLY_TIP_ATTRIBUTE,
  EARLY_TIP_DOWN_PROPERTY,
  EARLY_TIP_LIMIT_MS,
  EARLY_TIP_MAX_CENTS,
  EARLY_TIP_PROPERTY,
  EARLY_TIP_STORE,
  EARLY_TIP_TAKEN_ATTRIBUTE,
  FIRST_TIP_RECORD,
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
 *   (`stood`), in the record alone, and after a line break this browser's
 *   record of a first tip: a saved one can be sent, and its record be gone,
 *   before the bar takes the press. A browser that refuses the read leaves it
 *   out, and that press is never sent.
 * - It keeps that text also as the finger or the key of the press went down
 *   on the button (`down`; Enter and Space alone, not a key that repeats): a
 *   tip of another tab can end while the button is held, and the reader has
 *   not seen that end. The last such beginning stays on the window
 *   (`EARLY_TIP_DOWN_PROPERTY`) for a click that the bar's own code handles.
 *   A press the browser takes back (`pointercancel`) is no beginning.
 * - It keeps when that finger or key went down too: the event's own time,
 *   or the handler's where that is earlier. A busy page handles a finger
 *   late, and a tip can end between the finger and its handling. It keeps
 *   that moment on both clocks, each read in the handler: the wall clock
 *   (`at`, the press's time) and the page's own (`steady`). The page's
 *   clock can stand still while the computer sleeps, and the wall clock can
 *   be set back, so whoever asks how old the press is takes the larger age.
 *   A click with no beginning that the script saw has its own two times.
 *   An event's time may lie any length before its handling; the script sets
 *   no limit. A press that looks older is the safe side: it sends less.
 * - A beginning says whether a finger or a key made it: a pointer's click
 *   (`detail` above 0) takes a finger's, a click with no pointer takes a
 *   key's. So a click with neither (a screen reader's) is not judged by a
 *   finger that went down earlier and came up somewhere else. Nothing ends a
 *   beginning by time: on a busy phone a click can come long after its
 *   finger, and it must still find what stood as that finger went down.
 * - It forgets its press when the page is left, when it comes back from the
 *   back-forward cache, and when it becomes hidden (another tab, another
 *   app), as the bar does for a press of its own (hooks/read/useEarlyPress.ts):
 *   a reader who goes to another tab and tips there has no press waiting
 *   here.
 */
export const EARLY_TIP_SCRIPT = `(function(){var a="${EARLY_TIP_ATTRIBUTE}",k="${EARLY_TIP_TAKEN_ATTRIBUTE}",p="${EARLY_TIP_PROPERTY}",L=${EARLY_TIP_LIMIT_MS},M=${EARLY_TIP_MAX_CENTS},D="${EARLY_TIP_DOWN_PROPERTY}",u;function g(){try{var s=localStorage,n=s.getItem("${FIRST_TIP_RECORD}");return(s.getItem("${EARLY_TIP_STORE}")||"")+(n?"\\n"+n:"")}catch(x){}}function h(e){var t=e.target,b=t&&t.closest?t.closest("button["+a+"]"):null;if(b&&!e.repeat&&(!e.key||e.key===" "||e.key==="Enter")){var x=Math.max(0,performance.now()-e.timeStamp);self[D]=[b,g(),!e.key,Date.now()-x,performance.now()-x]}}function look(b){b.removeAttribute(k);b.removeAttribute("aria-busy")}function clear(){self[p]=null;var b=document.querySelectorAll("["+k+"]");for(var i=0;i<b.length;i++)look(b[i])}addEventListener("pointerup",function(e){u=e.timeStamp},true);addEventListener("pointerdown",h,true);addEventListener("keydown",h,true);addEventListener("pointercancel",function(){self[D]=null},true);document.addEventListener("click",function(e){var t=e.target,b=t&&t.closest?t.closest("button["+a+"]"):null;if(!b||b.getAttribute("aria-disabled")==="true")return;var v=b.getAttribute(a)||"";if(!/^[1-9][0-9]{0,6}$/.test(v))return;var c=+v;if(c>M)return;e.preventDefault();e.stopPropagation();var r=self[p];if(r&&Date.now()-r.at<L)return;var d=self[D],o=d&&d[0]===b&&d[2]===e.detail>0,n={at:o?d[3]:Date.now(),made:Math.min(e.timeStamp,performance.now(),e.detail>0&&u?u:1/0),cents:c,path:location.pathname};n.stood=g();n.down=o?d[1]:n.stood;n.steady=o?d[4]:n.made;self[D]=null;self[p]=n;b.setAttribute(k,"");b.setAttribute("aria-busy","true");setTimeout(function(){if(self[p]===n)look(b)},L)},true);addEventListener("pagehide",clear);document.addEventListener("visibilitychange",function(){if(document.visibilityState==="hidden")clear()});addEventListener("pageshow",function(e){if(e.persisted)clear()})})();`
