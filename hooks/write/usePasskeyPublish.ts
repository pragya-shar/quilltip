'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/convex/_generated/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { usePasskeyAuth } from '@/hooks/auth/usePasskeyAuth'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { rememberPasskeyRegistration } from '@/lib/auth/passkeyRegistration'
import {
  SIGN_IN_STORAGE_UNAVAILABLE,
  canSaveSignInStorage,
} from '@/lib/auth/storageProbe'
import { sessionLostStore } from '@/lib/passkey/lostPasskey'
import { ALREADY_SIGNED_IN } from '@/lib/passkey/alreadySignedIn'
import { signedInHere as sessionStored } from '@/lib/passkey/signedInHere'
import {
  PASSKEY_PUBLISH_WORDS,
  offersPasskey,
  passkeyPublishFailure,
} from '@/lib/drafts/passkeyPublish'

/**
 * A passkey whose answer was lost: 'resend' while the next tap sends that
 * same answer once more; 'spent' once it was sent again, or after a reload
 * (a reload cannot send it), when no tap here can publish and the person
 * signs in with that passkey instead.
 */
type Lost = 'none' | 'resend' | 'spent'

/** What EditorApp does around a signed-out writer's passkey (it owns the
 * kept press, as for the email sign-up). */
export type PasskeyPublishHooks = {
  /** Keeps the press, the name and the link for the publish that follows.
   * Synchronous: it runs inside the tap, before the system sheet. */
  keep: (fields: { name: string; handle: string }) => void
  /** The passkey made the account: the kept press follows (EditorApp), bound
   * to the authoritative account id returned by `auth:signIn`. */
  made: (account: string | null) => void
  /** No account was made by this press: the kept press is dropped. */
  drop: () => void
}

/**
 * "Create a passkey and publish" for a signed-out writer. Nothing loads and
 * no challenge is asked for until the sheet knows passkeys can be made here
 * (`offer` true); then a tap opens the system sheet at once.
 */
export function usePasskeyPublish(
  signedOut: boolean,
  hooks: PasskeyPublishHooks | null
) {
  const supported = usePasskeySupported()
  const asks = signedOut && supported && hooks !== null
  const registration = useQueryState(
    api.passkeys.registrationIsOpen,
    asks ? {} : 'skip',
    { callerIndependent: true }
  )
  // A backend without the function, or any error, counts as closed.
  const registrationOpen =
    registration.status === 'success'
      ? registration.data === true
      : registration.status === 'error'
        ? false
        : undefined
  useEffect(() => {
    if (registrationOpen !== undefined)
      rememberPasskeyRegistration(registrationOpen)
  }, [registrationOpen])
  const { run, pending, state } = usePasskeyAuth('register', {
    enabled: asks && registrationOpen === true,
  })
  const offer = offersPasskey({
    signedOut: asks,
    supported,
    registrationOpen,
    loader: state,
  })
  const [note, setNote] = useState<string | null>(null)
  const [lost, setLost] = useState<Lost>('none')
  const [made, setMade] = useState(false)
  // Refused as signed in: this page holds a session, so no press here
  // makes an account. Offered again once the page reads signed in and
  // then signed out, or once this browser stores no session.
  const [signedInHere, setSignedInHere] = useState(false)
  // Dropped because another tab signed in or signed out during the passkey
  // press: keep the superseded note visible even when the loader's post-run
  // challenge fetch rejects (`ALREADY_SIGNED_IN` after `made = true`) and
  // enters `state === 'failed'`.
  const [superseded, setSuperseded] = useState<'none' | 'dropped' | 'created'>(
    'none'
  )
  useEffect(() => {
    if (!asks) {
      setSignedInHere(false)
      setSuperseded('none')
    }
  }, [asks])
  // The session that refused it left this browser (a sign-out in another
  // tab) before this page read it: the passkey is offered again.
  useEffect(() => {
    if (!signedInHere) return
    const onStorage = () => {
      if (sessionStored()) return
      setSignedInHere(false)
      setNote(null)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [signedInHere])
  // A passkey kept as lost in this tab, from before a reload: its answer
  // cannot be sent from here, so the sheet says so from the start.
  useEffect(() => {
    if (!asks || !sessionLostStore().read()) return
    setLost((was) => (was === 'none' ? 'spent' : was))
    setNote((was) => was ?? PASSKEY_PUBLISH_WORDS.lost)
  }, [asks])

  /** From the tap, with nothing awaited before the system sheet. */
  const press = useCallback(
    (fields: { name: string; handle: string }) => {
      if (!hooks || pending || made) return
      if (!canSaveSignInStorage()) {
        setNote(SIGN_IN_STORAGE_UNAVAILABLE)
        return
      }
      hooks.keep(fields)
      setNote(null)
      setSuperseded('none')
      const started = run()
      if (!started) {
        // Not ready: the code or the challenge is loading again; the person
        // taps once more. What was kept for this press is dropped.
        hooks.drop()
        return
      }
      void started.then(
        (result) => {
          if (result.ok) {
            setMade(true)
            hooks.made(result.signedInAccount ?? null)
            return
          }
          hooks.drop()
          // The first lost answer may be sent once more; after that, none.
          setLost((was) =>
            result.failure.kind !== 'unknown'
              ? 'none'
              : was === 'none'
                ? 'resend'
                : 'spent'
          )
          setNote(passkeyPublishFailure(result.failure))
          if (result.failure.kind === 'superseded')
            setSuperseded(result.failure.created ? 'created' : 'dropped')
          if (
            result.failure.kind === 'refused' &&
            result.failure.code === ALREADY_SIGNED_IN
          )
            setSignedInHere(true)
        },
        // Answered on a page that loads afresh as the new account: nothing
        // goes on here, and what was kept for this press is dropped.
        () => hooks.drop()
      )
    },
    [hooks, pending, made, run]
  )

  return {
    offer,
    press,
    /** The press is on its way, or the passkey code or challenge loads.
     * After a failed load a press loads it again (and opens nothing). */
    busy: pending || made || state === 'idle' || state === 'loading',
    /** This network made enough accounts for now (the loader asks again). */
    limited: state === 'busy',
    // A retired page or failed passkey load says so at once, before any press,
    // unless no passkey button is offered here (spent or signedIn).
    note:
      state === 'retired'
        ? PASSKEY_PUBLISH_WORDS.retired
        : note === SIGN_IN_STORAGE_UNAVAILABLE || superseded !== 'none'
          ? note
          : state === 'failed' && lost !== 'spent' && !signedInHere
            ? PASSKEY_PUBLISH_WORDS.loadFailed
            : note,
    /** A passkey was made but its answer was lost. */
    lost: lost !== 'none',
    /** The next tap sends that answer once more and makes no second
     * passkey. */
    resend: lost === 'resend',
    /** No tap here can publish with that passkey: the person signs in with
     * it ("I have an account"). */
    spent: lost === 'spent' || superseded === 'created',
    /** Refused as signed in: no tap here makes an account, so no passkey
     * is offered again; "I have an account" loads the page with the
     * session. */
    signedIn: signedInHere,
  }
}
