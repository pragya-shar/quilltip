/**
 * Adds a first passkey to the signed-in account that has a password, with
 * no UI: the controller a screen drives. It is not a sign-in: it never calls
 * Convex Auth's `signIn` or `enter`, and a passkey added here does not mark
 * the page signed in (the account already is).
 *
 * Steps: `start` (the route's challenge, the preflight) → `confirm` (the
 * password) → `create` (from the tap: the system sheet, then the finish)
 * → `saved`. A refusal names a code (`AddCode`, lib/passkey/addWords.ts).
 *
 * Bound to one account and one sign-in. `start` takes the sign-in of a
 * page whose gate is not retired (components/providers/
 * AuthSessionProvider.tsx, lib/auth/accountMove.ts) and pins its token's
 * subject (`<account>|<id>`). Before each request, after each answer, after
 * anything that told listeners, and when the page is shown again, the page
 * is reconciled and the subject checked: the gate's last checked token and
 * this browser's stored one must both name it. A refreshed token of that
 * sign-in passes; another sign-in of the account, another account, a
 * sign-out or a retire ends the flow and sends nothing more. Every request
 * carries that checked token as its bearer, one HTTP request each: the
 * challenge through the site's route (`/api/passkey/add`), the password
 * check, the finish, its one resend and the account check. None goes
 * through the page's shared connection, which could send a queued request
 * after the page took another sign-in.
 *
 * What this does not promise: a request the server already received can
 * still act for the sign-in that sent it, after the page moved on. Other
 * tabs are not coordinated. With storage blocked, the pending marker is kept
 * for this page only.
 *
 * An unknown outcome stays unknown. Before the finish is sent, a pending
 * marker for this account is written to this tab's storage (only a marker:
 * no answer, id or time). Only a success, an account check that finds a
 * passkey, or a refusal that proves this answer cannot attach removes it.
 * While it stands, the flow offers "Check again" (the account check, then at
 * most one resend of the same answer) and never a new passkey; no timer
 * turns it into "no". Another account's marker is never looked at or
 * removed.
 *
 * The password is kept in one ref here, from a confirmed check until the
 * attempt is over, and cleared with the field it came from on every exit.
 */
import { ConvexHttpClient } from 'convex/browser'
import { api } from '@/convex/_generated/api'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import {
  reconcile as reconcileGate,
  storedSubject as storedSubjectOf,
} from '@/lib/auth/accountMove'
import { tokenSubject } from '@/lib/auth/tokenSubject'
import {
  createCeremony,
  RESEND_MARGIN_MS,
  type AddAnswer,
  type Ceremony,
  type Prepared,
} from './ceremony'
import { PAGE_RETIRED } from './pageRetired'
import {
  ADD_CANCELLED,
  ADD_DEVICE_UNSURE,
  ADD_OFFLINE,
  ADD_UNSUPPORTED,
  NOT_CONFIRMED,
  SESSION_CHANGED,
  allowedCode,
  type AddCode,
} from './addWords'

/** Where a notice's code was answered (`addLine`). */
export type NoticeAt = 'begin' | 'confirm' | 'finish' | 'again'
export type Notice = { at: NoticeAt; code: AddCode }

export type AddState =
  /** Not started, or "Not now". */
  | { step: 'idle' }
  /** The route's challenge is on its way. */
  | { step: 'starting' }
  /** The password field. `again`: to send the same answer once more. */
  | { step: 'password'; again: boolean; notice?: Notice }
  | { step: 'confirming'; again: boolean }
  /** "Create passkey": `ready` while a usable challenge is held. */
  | { step: 'create'; ready: boolean; notice?: Notice }
  /** The system sheet is open. */
  | { step: 'device' }
  /** The finish, or its one resend, is on its way. */
  | { step: 'adding' }
  /** The outcome is not known: "Check again" only. */
  | { step: 'unresolved' }
  | { step: 'checking' }
  /** This attempt added the passkey. */
  | { step: 'saved' }
  /** The account has a passkey (the account check, or the server said so). */
  | { step: 'has-passkey' }
  /** The device made a passkey and the server refused it. */
  | { step: 'not-added'; notice: Notice }
  /** Over, with nothing added: `start` may begin again. */
  | { step: 'ended'; notice: Notice }

/** The input the password comes from, cleared on every exit. */
export type PasswordField = { value: string }

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type VisibilityTarget = {
  readonly visibilityState: string
  addEventListener(type: 'visibilitychange', listener: () => void): void
  removeEventListener(type: 'visibilitychange', listener: () => void): void
}

export type AddFlowDeps = {
  /** The page's Convex client: its gate (`bound`, `handed`, `retired`). */
  gate: GatedConvexClient
  /** The page's auth state (`useConvexAuth().isAuthenticated`). */
  authenticated: () => boolean
  /** For "shown again". */
  doc?: VisibilityTarget | null
  /** This tab's storage (`sessionStorage`). */
  storage?: () => StorageLike | null
  fetch?: typeof globalThis.fetch
  now?: () => number
  reconcile?: (gate: GatedConvexClient) => boolean
  storedSubject?: (gate: GatedConvexClient) => string | null
  /** This page's pending markers, by account (one set for the page). */
  pending?: Set<string>
}

export type AddFlow = {
  state(): AddState
  subscribe(listener: () => void): () => void
  /** From "Add a passkey", "Try again", or after a reload. */
  start(): void
  /** From "Confirm password". False when nothing was sent. */
  confirm(field: PasswordField): boolean
  /** From "Create passkey", inside the tap: the system sheet opens at once. */
  create(): boolean
  /** From "Check again". */
  checkAgain(): boolean
  /** "Not now": ends the flow. A pending note stays. */
  notNow(): void
  dispose(): void
}

export const ADD_NOTE_KEY = 'quilltip:passkey:add-pending'
const noteKey = (account: string) => `${ADD_NOTE_KEY}:${account}`

/** The password check, the finish and the account check fail after this. */
export const CONFIRM_TIMEOUT_MS = 20_000
export const FINISH_TIMEOUT_MS = 30_000
export const READ_TIMEOUT_MS = 15_000

/** One creation at a time in this tab, whichever screen asks. */
let creating: object | null = null

/**
 * Accounts with a pending attempt, for every screen of this page: a copy
 * of each marker, so "Not now", a new screen, or storage that refuses
 * later still offer "Check again" only.
 */
const pendingOnPage = new Set<string>()

/** A server refusal's code: `data` itself (the password check), or
 * `data.code` (passkey steps); null when no answer came. */
function serverCode(error: unknown): string | null {
  const data = (error as { data?: unknown } | null)?.data
  if (typeof data === 'string') return data
  if (data && typeof data === 'object' && 'code' in data) {
    const code = (data as { code: unknown }).code
    return typeof code === 'string' ? code : null
  }
  return null
}

const refusal = (code: string) =>
  Object.assign(new Error(code), { data: { code, message: code } })

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No answer.')), ms)
    p.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

const offline = () =>
  typeof navigator !== 'undefined' && navigator.onLine === false

function tabStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

/**
 * What a finish answer proves (`code`: null when no answer came; 'OK' for a
 * success). `afterLost`: an earlier send of this answer was not answered.
 * - `saved`: this answer was added.
 * - `has-passkey`: the account has a passkey.
 * - `again`: refused before the challenge was used (password, freshness):
 *   the same answer may be sent once more after the password.
 * - `not-added`: this answer can no longer be added.
 * - `unknown`: it may still have been, or be, added.
 */
export type Verdict =
  | 'saved'
  | 'has-passkey'
  | 'again'
  | 'not-added'
  | 'unknown'

/** Refused only after the challenge was used: verification and attach. */
const AFTER_USE = new Set([
  'PASSKEY_NOT_VERIFIED',
  'CREDENTIAL_IN_USE',
  'ACCOUNTS_PAUSED',
  'PASSKEY_NETWORK_FULL',
])

/** Refused before or at the use, or at attach: nothing was added. */
const NOTHING_ADDED = new Set([
  ...AFTER_USE,
  'NOT_SIGNED_IN',
  'PASSKEY_UNAVAILABLE',
  'PASSKEY_PROOF_NEEDED',
  'PASSKEY_INVALID',
  'CHALLENGE_NOT_FOUND',
  'CHALLENGE_EXPIRED',
  // Refused before the challenge's use or at attach: either way nothing
  // was added. Not in AFTER_USE: after a lost answer it can come before
  // the use, and the first send may have been added.
  'WALLET_NOT_VERIFIED',
])

export function verdictOf(code: string | null, afterLost: boolean): Verdict {
  if (code === 'OK') return 'saved'
  if (code === 'PASSKEY_EXISTS') return 'has-passkey'
  if (!afterLost) {
    if (code === 'PASSWORD_NOT_ACCEPTED' || code === 'SIGN_IN_AGAIN')
      return 'again'
    if (code && NOTHING_ADDED.has(code)) return 'not-added'
    // No answer, a generic failure, or a first `CHALLENGE_USED` (another
    // send used it): it may have been added.
    return 'unknown'
  }
  // After a lost answer only a refusal past the challenge's use settles it:
  // this resend used the challenge, so the first send never could.
  if (code && AFTER_USE.has(code)) return 'not-added'
  return 'unknown'
}

export function createAddFlow(deps: AddFlowDeps): AddFlow {
  const gate = deps.gate
  const now = deps.now ?? Date.now
  const reconcile = deps.reconcile ?? reconcileGate
  const storedSubject = deps.storedSubject ?? storedSubjectOf
  const storage = deps.storage ?? tabStorage
  const pendingHere = deps.pending ?? pendingOnPage
  const listeners = new Set<() => void>()
  let state: AddState = { step: 'idle' }
  /** The current flow; ended flows' answers change nothing. */
  let live: object | null = null
  let pinned: string | null = null
  let account: string | null = null
  /** The one place the password is kept. */
  const password = { current: null as string | null }
  let field: PasswordField | null = null
  /** A step is on its way: a second press does nothing. */
  let busy = false
  /** Asked for the password to send the held answer once more. */
  let again = false
  /** The device's answer this attempt sent, while it may be sent again. */
  let attempt:
    | (AddAnswer & { resent: boolean; lost: boolean; sending: boolean })
    | null = null
  let ceremony: Ceremony | null = null
  let disposed = false

  const set = (next: AddState) => {
    state = next
    for (const listener of listeners) listener()
  }
  const alive = (me: object) => me === live && !disposed

  function client(bearer: string) {
    return new ConvexHttpClient(gate.url, {
      logger: false,
      auth: bearer,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    })
  }

  /** The page's sign-in now, if it is signed in, not retired, and the
   * gate's checked token and the stored one name the same one. */
  function subjectNow(): string | null {
    if (gate.retired || reconcile(gate) || gate.retired) return null
    if (!deps.authenticated()) return null
    const handed = tokenSubject(gate.handed)
    if (!handed || handed.split('|')[0] !== gate.bound) return null
    return storedSubject(gate) === handed ? handed : null
  }

  /** Null while the pinned sign-in holds; otherwise why not. */
  function broken(): AddCode | null {
    const subject = subjectNow()
    if (gate.retired) return PAGE_RETIRED
    return subject !== null && subject === pinned ? null : SESSION_CHANGED
  }

  /**
   * Checked after anything that told listeners, before a request: this is
   * still the live flow and the pinned sign-in holds. Returns the checked
   * token to send with (a refresh of it passes), or null: nothing is sent,
   * and a moved page ends the flow.
   */
  function bound(me: object): string | null {
    if (!alive(me)) return null
    const moved = broken()
    if (moved) {
      stop(moved)
      return null
    }
    return gate.handed ?? null
  }

  /** A pending marker only: no answer, id or time is kept. */
  function note(): boolean {
    if (account === null) return false
    if (pendingHere.has(account)) return true
    let found = false
    try {
      found = storage()?.getItem(noteKey(account)) != null
    } catch {
      return false
    }
    // Kept on the page too: storage that refuses later still finds it.
    if (found) pendingHere.add(account)
    return found
  }
  function writeNote(of: string) {
    pendingHere.add(of)
    try {
      storage()?.setItem(noteKey(of), '1')
    } catch {
      // The page's copy stands for it.
    }
  }
  function clearNote(of: string | null = account) {
    if (!of) return
    pendingHere.delete(of)
    try {
      storage()?.removeItem(noteKey(of))
    } catch {
      // Nothing more to do.
    }
  }

  /** The password and the field it came from (kept until the flow ends,
   * so a value typed after a refusal is cleared too). */
  function wipe() {
    password.current = null
    if (field) field.value = ''
  }

  /** Every exit: the password, the held answer and the challenge go. */
  function over(next: AddState) {
    // Every send answered and none added: this answer is gone, so nothing
    // can attach it.
    if (attempt && !attempt.lost && !attempt.sending) clearNote()
    if (creating === live) creating = null
    live = null
    busy = false
    again = false
    attempt = null
    wipe()
    field = null
    ceremony?.dispose()
    ceremony = null
    set(next)
  }
  const stop = (code: AddCode) =>
    over({ step: 'ended', notice: { at: 'begin', code } })

  const canResend = () =>
    attempt !== null &&
    !attempt.resent &&
    password.current !== null &&
    attempt.answerExpiresAt - now() > RESEND_MARGIN_MS

  /** Sends the held answer (the finish, or its one resend). */
  async function send(me: object, resend: boolean): Promise<Verdict | null> {
    const token = bound(me)
    if (!token || !attempt) return null
    const a = attempt
    const of = account!
    // Written before anything is sent: a reload, or a lost answer, then
    // offers "Check again" and never a new passkey.
    writeNote(of)
    // Writing it may tell a listener that ends the flow, or the page may
    // have moved: then nothing is sent. The device may keep the unused
    // passkey it just made. The marker is cleared on purpose (unless an
    // earlier send of this answer has no known outcome): this answer never
    // reached the account, so "Check again" would wait for nothing. It is
    // the same as a flow that ends while the system sheet is open.
    const checked = bound(me)
    if (!checked) {
      if (!a.lost) clearNote(of)
      return null
    }
    const afterLost = a.lost
    if (resend) a.resent = true
    a.sending = true
    let code: string | null
    try {
      await within(
        client(checked).action(api.passkeys.addPasskey, {
          challengeId: a.challengeId,
          response: a.response,
          password: password.current!,
        }),
        FINISH_TIMEOUT_MS
      )
      code = 'OK'
    } catch (error) {
      code = serverCode(error)
    }
    a.sending = false
    if (!alive(me)) return null
    const moved = broken()
    if (moved) {
      // The page moved on while this was answered: the note stays for a
      // later check; nothing more is sent.
      a.lost = true
      stop(moved)
      return null
    }
    const verdict = verdictOf(code, afterLost)
    if (verdict === 'saved' || verdict === 'has-passkey') {
      clearNote()
      over({ step: verdict === 'saved' ? 'saved' : 'has-passkey' })
    } else if (verdict === 'not-added') {
      clearNote()
      over({
        step: 'not-added',
        notice: { at: 'finish', code: allowedCode(code) },
      })
    } else if (verdict === 'again') {
      if (canResend()) {
        // Refused before the challenge was used: the password again, then
        // the same answer once more, with no new passkey.
        clearNote()
        wipe()
        again = true
        set({
          step: 'password',
          again: true,
          notice: { at: 'again', code: allowedCode(code) },
        })
      } else {
        clearNote()
        over({
          step: 'not-added',
          notice: { at: 'finish', code: allowedCode(code) },
        })
      }
    } else {
      a.lost = true
      if (!canResend()) wipe()
      set({ step: 'unresolved' })
    }
    return verdict
  }

  /** "Create passkey", with a challenge fetched when none is usable. */
  function toCreate(me: object, notice?: Notice) {
    const c = ceremony!
    if (c.hasFresh()) {
      set({ step: 'create', ready: true, ...(notice ? { notice } : {}) })
      return
    }
    set({ step: 'create', ready: false, ...(notice ? { notice } : {}) })
    c.prepare().then(
      () => {
        if (!alive(me) || state.step !== 'create') return
        const moved = broken()
        if (moved) return stop(moved)
        set({ ...state, ready: c.hasFresh() })
      },
      (error: unknown) => {
        if (!alive(me)) return
        const moved = broken()
        if (moved) return stop(moved)
        const code = serverCode(error)
        if (code === 'PASSKEY_EXISTS') return over({ step: 'has-passkey' })
        stop(allowedCode(code))
      }
    )
  }

  function onStale() {
    if (!live) return
    const moved = broken()
    if (moved) return stop(moved)
    if (state.step === 'create' && state.ready)
      set({ ...state, ready: ceremony?.hasFresh() ?? false })
  }

  function makeCeremony(me: object): Ceremony {
    return createCeremony('add', {
      now,
      retired: () => gate.retired === true,
      onStale,
      // No challenge is fetched by itself while an answer is held: during
      // the finish, its resend, or an unknown outcome.
      mayRenew: () =>
        alive(me) &&
        attempt === null &&
        state.step !== 'adding' &&
        state.step !== 'unresolved' &&
        state.step !== 'checking',
      begin: async () => {
        const token = bound(me)
        if (!token) throw refusal(gate.retired ? PAGE_RETIRED : SESSION_CHANGED)
        const res = await (deps.fetch ?? globalThis.fetch)('/api/passkey/add', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { Authorization: `Bearer ${token}` },
        })
        const body = (await res.json().catch(() => null)) as
          | { ok: true; begun: Prepared }
          | { ok: false; code: string }
          | null
        const after = broken()
        if (after) throw refusal(after)
        if (body?.ok) return body.begun
        throw refusal(body && !body.ok ? body.code : 'PASSKEY_FAILED')
      },
      finish: async (answer) => {
        // The sheet answered: checked again before anything is sent. An
        // ended flow, or a moved page, sends nothing; the passkey the
        // device made stays unused there.
        if (!alive(me)) throw refusal(SESSION_CHANGED)
        const moved = broken()
        if (moved) {
          stop(moved)
          throw refusal(moved)
        }
        attempt = { ...answer, resent: false, lost: false, sending: false }
        set({ step: 'adding' })
        const verdict = await send(me, false)
        if (verdict !== 'saved') throw refusal(verdict ?? SESSION_CHANGED)
      },
    })
  }

  function onShown() {
    if (deps.doc?.visibilityState !== 'visible' || !live) return
    const moved = broken()
    if (moved) stop(moved)
  }
  deps.doc?.addEventListener('visibilitychange', onShown)

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    start() {
      if (disposed || live || busy) return
      const subject = subjectNow()
      if (!subject) {
        stop(gate.retired ? PAGE_RETIRED : 'NOT_SIGNED_IN')
        return
      }
      const me = {}
      live = me
      pinned = subject
      account = subject.split('|')[0]!
      if (note()) {
        set({ step: 'unresolved' })
        return
      }
      const c = makeCeremony(me)
      ceremony = c
      busy = true
      set({ step: 'starting' })
      // A listener may have ended the flow: then nothing is fetched.
      if (!alive(me)) return
      c.prepare().then(
        () => {
          if (!alive(me)) return
          busy = false
          const moved = broken()
          if (moved) return stop(moved)
          set({ step: 'password', again: false })
        },
        (error: unknown) => {
          if (!alive(me)) return
          busy = false
          const moved = broken()
          if (moved) return stop(moved)
          const code = serverCode(error)
          // Not fresh: the password makes it so, then a challenge is asked.
          if (code === 'SIGN_IN_AGAIN')
            return set({ step: 'password', again: false })
          if (code === 'PASSKEY_EXISTS') return over({ step: 'has-passkey' })
          stop(allowedCode(code))
        }
      )
    },

    confirm(input) {
      if (busy || !live || state.step !== 'password') return false
      const me = live
      const typed = input.value
      field = input
      if (!typed) return false
      const moved = broken()
      if (moved) {
        stop(moved)
        return false
      }
      busy = true
      set({ step: 'confirming', again })
      // A listener may have ended the flow, or the page moved: then the
      // password is not sent.
      const token = bound(me)
      if (!token) return false
      within(
        client(token).action(api.confirm.confirmPassword, {
          password: typed,
        }),
        CONFIRM_TIMEOUT_MS
      )
        .then(
          (answer): string | null =>
            (answer as { fresh?: unknown } | null)?.fresh === true
              ? null
              : NOT_CONFIRMED,
          (error: unknown): string =>
            serverCode(error) ?? (offline() ? ADD_OFFLINE : NOT_CONFIRMED)
        )
        .then((code) => {
          if (!alive(me)) return
          busy = false
          const after = broken()
          if (after) return stop(after)
          if (code === 'NO_PASSWORD' || code === 'NOT_SIGNED_IN') {
            return over({ step: 'ended', notice: { at: 'confirm', code } })
          }
          if (code) {
            // A failed or false check never goes on.
            return set({
              step: 'password',
              again,
              notice: { at: 'confirm', code: allowedCode(code) },
            })
          }
          password.current = typed
          if (again && attempt) {
            if (!canResend()) {
              clearNote()
              return over({
                step: 'not-added',
                notice: { at: 'finish', code: 'CHALLENGE_EXPIRED' },
              })
            }
            again = false
            busy = true
            set({ step: 'adding' })
            void send(me, true).finally(() => {
              if (alive(me)) busy = false
            })
            return
          }
          toCreate(me)
        })
      return true
    },

    create() {
      if (busy || !live || state.step !== 'create' || attempt) return false
      if (creating && creating !== live) return false
      const me = live
      if (note()) {
        set({ step: 'unresolved' })
        return false
      }
      const moved = broken()
      if (moved) {
        stop(moved)
        return false
      }
      if (password.current === null) {
        set({ step: 'password', again: false })
        return false
      }
      const c = ceremony!
      const started = c.run()
      if (!started) {
        toCreate(me)
        return false
      }
      busy = true
      creating = me
      set({ step: 'device' })
      void started.then((result) => {
        if (creating === me) creating = null
        if (!alive(me)) return
        busy = false
        // The finish was sent: its own answer set the step.
        if (attempt || result.ok) return
        const moved = broken()
        if (moved) return stop(moved)
        const failure = result.failure
        if (failure.kind === 'refused' && failure.code === PAGE_RETIRED)
          return stop(PAGE_RETIRED)
        if (failure.kind === 'unsupported') return stop(ADD_UNSUPPORTED)
        // Nothing was sent either way. The create step's own "not allowed"
        // (`addFailureOf`; a person who tapped Cancel) gets the calm line
        // that nothing was added to the account. Any other error may come
        // after the device saved a passkey, so it says the device may keep
        // one.
        toCreate(me, {
          at: 'begin',
          code:
            failure.kind === 'cancelled' ? ADD_CANCELLED : ADD_DEVICE_UNSURE,
        })
      })
      return true
    },

    checkAgain() {
      if (busy || !live || state.step !== 'unresolved') return false
      const me = live
      const moved = broken()
      if (moved) {
        stop(moved)
        return false
      }
      busy = true
      set({ step: 'checking' })
      const token = bound(me)
      if (!token) return false
      within(
        client(token).query(api.passkeys.myPasskey, {}),
        READ_TIMEOUT_MS
      ).then(
        async (mine) => {
          if (!alive(me)) return
          const after = broken()
          if (after) return stop(after)
          if (mine !== null) {
            clearNote()
            return over({ step: 'has-passkey' })
          }
          if (canResend()) {
            set({ step: 'adding' })
            await send(me, true)
          } else {
            wipe()
            set({ step: 'unresolved' })
          }
          if (alive(me)) busy = false
        },
        () => {
          if (!alive(me)) return
          busy = false
          const after = broken()
          if (after) return stop(after)
          set({ step: 'unresolved' })
        }
      )
      return true
    },

    notNow() {
      if (!live && state.step === 'idle') return
      over({ step: 'idle' })
    },

    dispose() {
      if (disposed) return
      deps.doc?.removeEventListener('visibilitychange', onShown)
      // Set first: a listener told of the ending cannot start again.
      disposed = true
      over({ step: 'idle' })
      listeners.clear()
    },
  }
}
