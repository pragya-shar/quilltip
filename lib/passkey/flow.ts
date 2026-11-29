/**
 * The passkey ceremony wired to Convex and Convex Auth, with no React: for a
 * flow that is not a component (the newcomer's start sheet). `usePasskeyAuth`
 * is this inside a hook.
 *
 * 1. `prepare()` when the screen opens: it fetches the challenge, so the tap
 *    does not wait for the network (Safari refuses WebAuthn after an await).
 * 2. `run()` from the tap handler, with nothing awaited before it. It opens
 *    the system sheet, signs in through `signIn('passkey', …)`, and on
 *    success marks the session signed in (it then confirms with the backend,
 *    as a password sign-in does). It returns null while a run is going.
 * 3. `dispose()` when the screen closes.
 *
 * Creating an account resolves once the passkey is verified and the account
 * is written. `api.passkeys.myPasskey` then reads `setting-up`, and shows the
 * payment account's address once its deploy is confirmed (`ready`). Nothing
 * here waits for that; the grant needs no address from the client.
 */
import { api } from '@/convex/_generated/api'
import { signInSession } from '@/lib/auth/session'
import {
  createCeremony,
  type CeremonyDeps,
  type PasskeyKind,
  type PasskeyResult,
  type Prepared,
} from './ceremony'

/**
 * The parts of a Convex client this needs. Pass a `ConvexHttpClient`, not
 * the page's `ConvexReactClient`: the challenge is fetched before any tap,
 * and the React client counts a request in flight as unsaved, so leaving
 * the page would ask "Leave page?".
 */
export type PasskeyConvex = {
  mutation(
    fn: typeof api.passkeys.beginRegistration | typeof api.passkeys.beginSignIn,
    args: { origin: string; credentialId?: string }
  ): Promise<unknown>
}

export type PasskeyFlow = {
  prepare(): Promise<Prepared>
  /** Whether a fresh challenge is held: a tap then opens the sheet at once. */
  hasFresh(): boolean
  /**
   * Creating: a passkey was made and its answer may not have reached the
   * server. The next `run()` sends it again (no system sheet, never a second
   * passkey). When this is false after such a failure, the challenge ended:
   * sign in with the passkey just made before offering to create again.
   */
  hasUnsent(): boolean
  run(): Promise<PasskeyResult> | null
  dispose(): void
}

export function createPasskeyFlow(
  kind: PasskeyKind,
  deps: {
    convex: PasskeyConvex
    /** Convex Auth's `signIn` from `useAuthActions`. */
    signIn: CeremonyDeps['signIn']
    /** Told when the held challenge is gone and its renewal failed. */
    onStale?: () => void
    /**
     * Signing in: only this passkey (the one a creating run just made, when
     * its outcome was not known: `PasskeyResult.credentialId`).
     */
    credentialId?: string
  }
): PasskeyFlow {
  const ceremony = createCeremony(kind, {
    // Async, so a client that throws makes a rejected fetch (retried by
    // the tap), never an exception in the caller's mount.
    begin: async (origin) =>
      (await deps.convex.mutation(
        kind === 'register'
          ? api.passkeys.beginRegistration
          : api.passkeys.beginSignIn,
        kind === 'signIn' && deps.credentialId
          ? { origin, credentialId: deps.credentialId }
          : { origin }
      )) as Prepared,
    signIn: deps.signIn,
    onStale: deps.onStale,
  })
  return {
    prepare: () => ceremony.prepare(),
    hasFresh: () => ceremony.hasFresh(),
    hasUnsent: () => ceremony.hasUnsent(),
    run() {
      const started = ceremony.run()
      if (!started) return null
      return started.then((result) => {
        if (result.ok) signInSession.markSignedIn()
        return result
      })
    },
    dispose: () => ceremony.dispose(),
  }
}
