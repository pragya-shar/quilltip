import { DESK_EMPTY_ATTR, DRAFTS_HERE_KEY } from '@/lib/drafts/draftsHere'
import { EMERGENCY_KEY, LEGACY_BACKUP_KEY } from '@/lib/drafts/record'
import { SESSION_ATTR } from '@/shell/prePaint'

/** Marks <html> when the desk can only be empty: no session is held (the
 * shell's own pre-paint script says so) and this browser keeps no draft.
 * An address with more than the path may be a sign-in on its way. Plain
 * ES5; never throws, and with storage blocked it marks nothing. */
export const DESK_EMPTY_SCRIPT = [
  'try{var r=document.documentElement,s=localStorage,i=0,h=location.search',
  `||r.getAttribute("${SESSION_ATTR}")==="held"`,
  ...[DRAFTS_HERE_KEY, LEGACY_BACKUP_KEY].map((key) => `||s.getItem("${key}")`),
  // Every place an emergency copy can be: the first, and drafts' own.
  `;for(;!h&&i<s.length;i++)h=(s.key(i)||"").indexOf("${EMERGENCY_KEY}")===0;`,
  `if(!h)r.setAttribute("${DESK_EMPTY_ATTR}","")}catch(e){}`,
].join('')

/**
 * Before the desk is parsed: a first visitor sees the empty desk, with its
 * way to a new article, in the first paint. The desk itself learns what this
 * browser holds only once its code has run and the device store has answered.
 */
export function DeskFirstPaint({
  nonce,
}: {
  /** The CSP nonce for the inline pre-paint script. */
  nonce?: string
}) {
  return (
    <script
      nonce={nonce}
      dangerouslySetInnerHTML={{ __html: DESK_EMPTY_SCRIPT }}
    />
  )
}
