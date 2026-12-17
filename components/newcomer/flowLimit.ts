/** The wait in which a first tip's account and gift usually answer. Past
 * it nothing ends on a guess: an answer that may still land keeps the
 * attempt, the bar says that it is still at work, and the grant is asked again
 * less often. Its own module, so code that needs only the limit (the tip
 * bar's parts) loads none of the flow. */
export const FLOW_LIMIT_MS = 30_000

/** A press held while its challenge is on the way acts when that comes
 * within this long; later, the sheet asks for one more tap. Under the
 * 5 s the browsers keep a press's permission to ask for a passkey. */
export const HELD_PRESS_MS = 4_000
