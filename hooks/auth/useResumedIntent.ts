'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import {
  takeIntent,
  takeIntentWithOrigin,
  type SignInIntent,
} from '@/lib/auth/intent'
import { useAuthPhase } from './useAuthPhase'

/**
 * The intent of this kind the person signed in with, once, on its own page:
 * the surface that owns the kind restores its own state from it (the
 * article view chooses the line and sets the amount within the intent's
 * ceiling) and sends nothing. Null until the person is signed in, and for
 * an intent of another kind, for another page, or expired. It survives a
 * full page load between opening the sheet and signing in.
 */
export function useResumedIntent<K extends SignInIntent['kind']>(
  kind: K
): Extract<SignInIntent, { kind: K }> | null {
  const phase = useAuthPhase()
  const pathname = usePathname()
  const [intent, setIntent] = useState<Extract<
    SignInIntent,
    { kind: K }
  > | null>(null)
  useEffect(() => {
    if (phase !== 'signed-in') return
    // The address the person is on, read from the address bar because the
    // intent was saved with it (`window.location`, as the saves read it).
    // A surface may rename its own address in place (Write's /write/new to
    // /write/l-…, shell/renameAddress.ts); the router's path follows that rename,
    // so it changes with it and only says when to look again.
    const taken = takeIntent(kind, window.location.pathname)
    if (taken) setIntent(taken)
  }, [phase, kind, pathname])
  return intent
}

/**
 * `useResumedIntent`, with whether the sign-in made the account in this
 * call (`created`). For a surface that applies what a newcomer typed
 * before having an account: only when `created` is true.
 */
export function useResumedIntentWithOrigin<K extends SignInIntent['kind']>(
  kind: K
): { intent: Extract<SignInIntent, { kind: K }>; created: boolean } | null {
  const phase = useAuthPhase()
  const pathname = usePathname()
  const [taken, setTaken] = useState<{
    intent: Extract<SignInIntent, { kind: K }>
    created: boolean
  } | null>(null)
  useEffect(() => {
    if (phase !== 'signed-in') return
    // The address the person is on, read from the address bar because the
    // intent was saved with it (`window.location`, as the saves read it).
    // A surface may rename its own address in place (Write's /write/new to
    // /write/l-…, shell/renameAddress.ts); the router's path follows that rename,
    // so it changes with it and only says when to look again.
    const found = takeIntentWithOrigin(kind, window.location.pathname)
    if (found) setTaken(found)
  }, [phase, kind, pathname])
  return taken
}
