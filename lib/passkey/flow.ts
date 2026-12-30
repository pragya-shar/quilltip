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
import { signedInHere } from './signedInHere'
import {
  createCeremony,
  type CeremonyDeps,
  type PasskeyKind,
  type PasskeyResult,
  type Prepared,
  type RunOptions,
} from './ceremony'
import {
  CHALLENGE_LIFE_MS,
  LATE_ANSWER_MARGIN_MS,
  sessionLostStore,
  type KeptPasskey,
  type LostOutcome,
  type LostStore,
} from './lostPasskey'

/**
 * The parts of a Convex client this needs. Pass a `ConvexHttpClient`, not
 * the page's `ConvexReactClient`: the challenge is fetched before any tap,
 * and the React client counts a request in flight as unsaved, so leaving
 * the page would ask "Leave page?".
 */
export type PasskeyConvex = {
  mutation(
    fn:
      | typeof api.passkeys.beginRegistration
      | typeof api.passkeys.beginSignIn
      | typeof api.passkeys.lostPasskeyOutcome,
    args: Record<string, string>
  ): Promise<unknown>
}

/** `lostPasskeyOutcome`'s answer, before the passkey's id is added. */
type ServerOutcome = LostOutcome extends infer O
  ? O extends LostOutcome
    ? Omit<O, 'credentialId'>
    : never
  : never

export type PasskeyFlow = {
  prepare(): Promise<Prepared>
  /** Whether a fresh challenge is held: a tap then opens the sheet at once. */
  hasFresh(): boolean
  /**
   * Creating: the passkey just made whose answer was lost (the run ended
   * `unknown`), or null. While set, `run()` makes no passkey: sign in with
   * this one (`createPasskeyFlow('signIn', { credentialId })`), which finds
   * the account if it was made. Kept across a reload in this tab.
   */
  lostCredential(): string | null
  /**
   * Creating: the lost passkey with the end of its answer's challenge (this
   * page's clock). Hand it to the bound sign-in (`kept`), so it knows when
   * the answer can no longer arrive even with no storage.
   */
  lostPasskey(): KeptPasskey | null
  /**
   * Creating: forget the lost passkey so the next tap may make a new one.
   * Only with the bound sign-in's `noAccount` answer for this passkey; any
   * other answer does nothing and returns false, since the lost answer may
   * have made the account.
   */
  forgetLost(answer: PasskeyResult | LostOutcome): boolean
  /**
   * Creating: asks the server what became of the lost passkey, with no
   * ceremony (`lostPasskeyOutcome`): for a passkey that is not on this
   * device, whose bound sign-in can only be cancelled. `none` may be passed
   * to `forgetLost`; `wait` says when to ask again; `account` means the
   * account exists, with a passkey that is not here; `unknown` means the
   * server cannot tell. Null when no passkey is lost.
   */
  checkLost(): Promise<LostOutcome | null>
  /** `options.stopped`: creating, see `RunOptions` (nothing is sent once
   * it says true after the device answered). */
  run(options?: RunOptions): Promise<PasskeyResult> | null
  /** Whether the system sheet is up (nothing answered or sent yet). */
  atDevice(): boolean
  /** Closes the system sheet: the run ends `cancelled`. False once the
   * device has answered. */
  cancel(): boolean
  dispose(): void
}

export function createPasskeyFlow(
  kind: Exclude<PasskeyKind, 'add'>,
  deps: {
    convex: PasskeyConvex
    /** Convex Auth's `signIn` from `useAuthActions`. */
    signIn: CeremonyDeps['signIn']
    /** Told when the held challenge is gone and its renewal failed. */
    onStale?: () => void
    /** Creating: whether the page is retired (`CeremonyDeps['retired']`). */
    retired?: () => boolean
    /** Creating: whether the page holds a session (`signedInHere` by
     * default). */
    signedIn?: () => boolean
    /** This client's deployment URL (or lazy getter) for press-turn allocation. */
    deploymentUrl?: string | (() => string | undefined)
    /** True only when this page read signed out from the server's answer. */
    serverSignedOut?: () => boolean
    /**
     * Creating: how the challenge is fetched. By default through the site's
     * route (`/api/passkey/registration`), which adds the caller key the
     * per-caller limit counts.
     */
    beginRegistration?: (origin: string) => Promise<Prepared>
    /**
     * Signing in: only this passkey (the one a creating run just made, when
     * its outcome was not known: `PasskeyResult.credentialId`).
     */
    credentialId?: string
    /** Where the lost passkey's id is kept; this tab's session by default. */
    lost?: LostStore
    /**
     * Signing in with `credentialId`: the creating flow's own record of it
     * (`lostPasskey()`), used when nothing is kept in storage.
     */
    kept?: KeptPasskey | null
    now?: () => number
  }
): PasskeyFlow {
  const lost = deps.lost ?? sessionLostStore()
  const now = deps.now ?? Date.now
  /** Signing in bound: when this flow first heard "no such passkey". */
  const heard = { firstNoAccountAt: null as number | null }
  const ceremony = createCeremony(kind, {
    lost,
    // Async, so a client that throws makes a rejected fetch (retried by
    // the tap), never an exception in the caller's mount.
    begin: async (origin) =>
      kind === 'register'
        ? (deps.beginRegistration ?? beginRegistrationHere)(origin)
        : ((await deps.convex.mutation(
            api.passkeys.beginSignIn,
            deps.credentialId
              ? { origin, credentialId: deps.credentialId }
              : { origin }
          )) as Prepared),
    signIn: deps.signIn,
    onStale: deps.onStale,
    retired: deps.retired,
    // Creating, from any screen: a page that holds a session makes no
    // passkey account.
    signedIn: deps.signedIn ?? signedInHere,
    deploymentUrl: deps.deploymentUrl,
    serverSignedOut: deps.serverSignedOut,
  })
  return {
    prepare: () => ceremony.prepare(),
    hasFresh: () => ceremony.hasFresh(),
    lostCredential: () => ceremony.lostCredential(),
    lostPasskey: () => ceremony.lostPasskey(),
    forgetLost: (answer) => ceremony.forgetLost(answer),
    async checkLost() {
      const kept = ceremony.lostPasskey()
      if (!kept) return null
      const { credentialId } = kept
      if (!kept.challengeId) return { credentialId, outcome: 'unknown' }
      const answer = (await deps.convex.mutation(
        api.passkeys.lostPasskeyOutcome,
        { challengeId: kept.challengeId, credentialId }
      )) as ServerOutcome
      return { credentialId, ...answer }
    },
    run(options) {
      const started = ceremony.run(options)
      if (!started) return null
      return started.then((result) => {
        if (result.ok) signInSession.markSignedIn()
        return deps.credentialId
          ? bound(
              result,
              deps.credentialId,
              lost,
              deps.kept ?? null,
              heard,
              now()
            )
          : result
      })
    },
    atDevice: () => ceremony.atDevice(),
    cancel: () => ceremony.cancel(),
    dispose: () => ceremony.dispose(),
  }
}

/**
 * One screen keeps one bound flow: with nothing kept, the wait counts from
 * that flow's first answer, so a new flow would start it again.
 *
 * A sign-in bound to the lost passkey. Signed in: it is no longer lost. The
 * server knows no such passkey (`PASSKEY_NO_ACCOUNT`, for that passkey's own
 * answer) while its lost answer may still arrive late and make the account:
 * not yet, try again at `retryAt`. After that: it made no account here, and
 * the kept id is cleared. The end comes from the stored record, or the
 * creating flow's own, or, with neither, a whole challenge life from when
 * this flow first heard it (the lost answer was sent before then).
 */
function bound(
  result: PasskeyResult,
  credentialId: string,
  lost: LostStore,
  given: KeptPasskey | null,
  heard: { firstNoAccountAt: number | null },
  now: number
): PasskeyResult {
  const stored = lost.read()
  const mine = stored?.credentialId === credentialId
  if (result.ok) {
    if (mine) lost.clear()
    return result
  }
  if (
    result.failure.kind === 'refused' &&
    result.failure.code === 'PASSKEY_NO_ACCOUNT' &&
    result.credentialId === credentialId
  ) {
    const known =
      (mine ? stored : null) ??
      (given?.credentialId === credentialId ? given : null)
    heard.firstNoAccountAt ??= now
    const ends = known
      ? known.answerExpiresAt
      : heard.firstNoAccountAt + CHALLENGE_LIFE_MS
    const retryAt = ends + LATE_ANSWER_MARGIN_MS
    if (now < retryAt) return { ...result, notYet: true, retryAt }
    if (mine) lost.clear()
    return { ...result, noAccount: true }
  }
  return result
}

/**
 * The registration challenge through the site's own route. A refusal comes
 * back with its code, shaped as a server refusal (`data.code`), so the
 * screen names it as it names any other.
 */
export async function beginRegistrationHere(
  _origin: string
): Promise<Prepared> {
  const res = await fetch('/api/passkey/registration', {
    method: 'POST',
    credentials: 'same-origin',
  })
  const body = (await res.json().catch(() => null)) as
    | { ok: true; begun: Prepared }
    | { ok: false; code: string }
    | null
  if (body?.ok) return body.begun
  const code = body && !body.ok ? body.code : 'PASSKEY_FAILED'
  throw Object.assign(new Error(code), { data: { code, message: code } })
}
