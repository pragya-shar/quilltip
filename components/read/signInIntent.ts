/**
 * The sign-in package's intent contract (`lib/auth/intent.ts`), as the read
 * view uses it: build intents only with `tipIntent` and `keepIntent`; the
 * store (`saveIntent`) keeps them, and `useResumedIntent` takes one back on
 * its own page after sign-in.
 *
 * The read view's own helper is at the end: the return path that keeps the
 * line's anchor, for the shell's `signInHref` (no script).
 */
export {
  INTENT_KEY,
  INTENT_MAX_BYTES,
  INTENT_TTL_MS,
  amountWithin,
  clearIntent,
  followIntent,
  keepIntent,
  markIntentSignedIn,
  parseIntent,
  publishIntent,
  readIntent,
  saveIntent,
  takeIntent,
  tipIntent,
  type IntentAmount,
  type IntentPassage,
  type SignInIntent,
} from '@/lib/auth/intent'

/** Where sign-in returns: the article, at the line when there is one. */
export function returnPathFor(articleHref: string, anchor: string | null) {
  return anchor ? `${articleHref}#${anchor}` : articleHref
}
