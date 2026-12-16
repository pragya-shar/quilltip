/** The wait in which a first tip's account and gift usually answer. Past
 * it nothing ends on a guess: an answer that may still land keeps the
 * attempt, the bar says that it is still at work, and the grant is asked again
 * less often. Its own module, so code that needs only the limit (the tip
 * bar's parts) loads none of the flow. */
export const FLOW_LIMIT_MS = 30_000
