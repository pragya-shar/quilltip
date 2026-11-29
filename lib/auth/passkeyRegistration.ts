/**
 * Whether passkeys can be made here (`passkeys.registrationIsOpen`), as far
 * as this page load knows. The sign-in form reads it once, when it mounts,
 * to choose its order, and never changes that order after its first paint.
 * Any answer read later (the server's for /signin, or the form's own
 * subscription) is kept here for the next form this page load opens.
 *
 * Open says only that the switch is on: a registration can still be refused
 * (no sponsor key, new accounts paused, the caller's limit).
 */
let known: boolean | undefined

/** The last answer this page load had, or undefined before any. */
export function knownPasskeyRegistration(): boolean | undefined {
  return known
}

export function rememberPasskeyRegistration(open: boolean): void {
  known = open
}
