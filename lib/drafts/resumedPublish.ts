/**
 * Back from signing in after a signed-out Publish: what the Publish sheet
 * takes from the kept press. The name and link typed before signing up go
 * with it only when that sign-in made the account (`created`, from
 * useResumedIntentWithOrigin); the account still decides
 * (handles.keepFirstProfile). Any other account presses Publish itself.
 */
export function keptFields(
  resumed: {
    intent: { kind: string; name?: string; handle?: string }
    created: boolean
  } | null
): { name: string; handle: string } | undefined {
  if (!resumed || resumed.created !== true) return undefined
  const { name, handle } = resumed.intent
  return name !== undefined && handle !== undefined
    ? { name, handle }
    : undefined
}

/** The form the sign-in sheet starts with: a newcomer's Publish (with a
 * name and link) makes an account; "I have an account" signs in. */
export function signInModeFor(
  fields: { name: string; handle: string } | null
): 'create' | 'sign-in' {
  return fields ? 'create' : 'sign-in'
}
