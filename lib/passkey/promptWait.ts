/** How long the system's passkey prompt may stay unanswered before the page
 * says where to look and offers a way out. Long enough for a person who saw
 * the prompt at once, and far under the prompt's own limit. */
export const PASSKEY_HINT_MS = 6_000

/** Where to look, when nothing has come of the prompt. */
export const PASSKEY_LOOK =
  'Still waiting. Look for a passkey prompt from your device or browser.'

/** A press that asks for a passkey is drawn as pressed at least this long,
 * also when the browser refuses at once and shows no prompt. The words that
 * say so may be the ones already there: the reader sees that this press was
 * heard, and that they answer it. */
export const PROMPT_SEEN_MS = 500
