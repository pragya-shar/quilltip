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
