/** Whether a sign-in did not go on because the page loads afresh
 * (lib/auth/accountMove.ts `AccountMoved`). */
export const isMoved = (error: unknown) =>
  error instanceof Error && error.name === 'AccountMoved'

/** The standalone form stopped before calling the password provider. */
export class FreshSignInRequired extends Error {
  constructor(readonly storageUnreadable: boolean) {
    super('Fresh sign-in required')
  }
}

/** `enter()` stopped before creating a new account because browser storage
 * cannot save the new session. Carries `data.code = 'STORAGE_UNAVAILABLE'`
 * so passkey callers treat it as a definite pre-send refusal (never an
 * unknown server outcome). */
export class SignInStorageUnavailable extends Error {
  readonly data = { code: 'STORAGE_UNAVAILABLE' as const }
  constructor() {
    super('Sign-in storage unavailable')
    this.name = 'SignInStorageUnavailable'
  }
}
