/** Whether a sign-in did not go on because the page loads afresh
 * (lib/auth/accountMove.ts `AccountMoved`). */
export const isMoved = (error: unknown) =>
  error instanceof Error && error.name === 'AccountMoved'

/** Why a sign-in or sign-up answer was dropped after a newer press settled. */
export type SupersededReason = 'another-account' | 'signed-out'

/** A sign-in or sign-up answered on the server, but a newer press in another
 * tab (another account or a sign-out) had already settled first. Nothing was
 * written to browser storage, and the dropped session was ended on the server.
 * Carries `data.code = 'SUPERSEDED_SIGN_IN'` so passkey callers treat it as a
 * definite known outcome rather than an unknown/lost registration. */
export class SupersededSignIn extends Error {
  readonly data: {
    readonly code: 'SUPERSEDED_SIGN_IN'
    readonly reason: SupersededReason
    readonly created: boolean
  }
  constructor(
    readonly reason: SupersededReason,
    readonly created: boolean
  ) {
    super(
      reason === 'signed-out'
        ? 'Sign-in superseded by sign-out'
        : 'Sign-in superseded by another account'
    )
    this.name = 'SupersededSignIn'
    this.data = {
      code: 'SUPERSEDED_SIGN_IN',
      reason,
      created,
    }
  }
}

/** Whether a sign-in or sign-up was dropped because a newer press settled first. */
export const isSuperseded = (error: unknown): error is SupersededSignIn =>
  error instanceof SupersededSignIn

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
