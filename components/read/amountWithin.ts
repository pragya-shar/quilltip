/**
 * The amount a resumed tip starts at: the largest choice that does not
 * exceed the intent's ceiling, or null when none fits. Never raised. Its own
 * module, so the tip bar reads it without loading the sign-in intent code.
 */
export function amountWithin(
  ceilingCents: number,
  choicesCents: readonly number[]
): number | null {
  let best: number | null = null
  for (const cents of choicesCents)
    if (cents <= ceilingCents && (best === null || cents > best)) best = cents
  return best
}
