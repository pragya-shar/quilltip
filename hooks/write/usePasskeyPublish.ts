'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/convex/_generated/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { usePasskeyAuth } from '@/hooks/auth/usePasskeyAuth'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { rememberPasskeyRegistration } from '@/lib/auth/passkeyRegistration'
import {
  offersPasskey,
  passkeyPublishFailure,
} from '@/lib/drafts/passkeyPublish'

/** What EditorApp does around a signed-out writer's passkey (it owns the
 * kept press, as for the email sign-up). */
export type PasskeyPublishHooks = {
  /** Keeps the press, the name and the link for the publish that follows.
   * Synchronous: it runs inside the tap, before the system sheet. */
  keep: (fields: { name: string; handle: string }) => void
  /** The passkey made the account: the kept press follows (EditorApp). */
  made: () => void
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
    asks ? {} : 'skip'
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
  const [made, setMade] = useState(false)

  /** From the tap, with nothing awaited before the system sheet. */
  const press = useCallback(
    (fields: { name: string; handle: string }) => {
      if (!hooks || pending || made) return
      hooks.keep(fields)
      const started = run()
      if (!started) {
        // Not ready: the code or the challenge is loading again; the person
        // taps once more. Nothing was kept for this press.
        hooks.drop()
        return
      }
      setNote(null)
      void started.then((result) => {
        if (result.ok) {
          setMade(true)
          hooks.made()
          return
        }
        hooks.drop()
        setNote(passkeyPublishFailure(result.failure))
      })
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
    note,
  }
}
