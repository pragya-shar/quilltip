'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import {
  takeIntent,
  takeIntentWithOrigin,
  type SignInIntent,
} from '@/lib/auth/intent'
import { useAuthPhase } from './useAuthPhase'
import { useBoundAccount } from './useBoundAccount'

/**
 * The intent of this kind the person signed in with, once, on its own page:
 * the surface that owns the kind restores its own state from it (the
 * article view chooses the line and sets the amount within the intent's
 * ceiling) and sends nothing. Waits until the page is bound to an account;
 * null for an intent of another account, kind, page, or expired.
 */
export function useResumedIntent<K extends SignInIntent['kind']>(
  kind: K,
  forAccount?: string | null
): Extract<SignInIntent, { kind: K }> | null {
  const phase = useAuthPhase()
  const bound = useBoundAccount()
  const [taken, setTaken] = useState<{
    intent: Extract<SignInIntent, { kind: K }>
    account: string
  } | null>(null)
  const pathname = usePathname()
  useEffect(() => {
    if (phase !== 'signed-in' || !bound) return
    if (forAccount !== undefined && forAccount !== bound) return
    // The address the person is on, read from the address bar because the
    // intent was saved with it (`window.location`, as the saves read it).
    // A surface may rename its own address in place (Write's /write/new to
    // /write/l-…, shell/renameAddress.ts); the router's path follows that rename,
    // so it changes with it and only says when to look again.
    const found = takeIntent(kind, window.location.pathname, bound)
    if (found) setTaken({ intent: found, account: bound })
  }, [phase, bound, forAccount, kind, pathname])
  if (!taken || taken.account !== bound) return null
  if (forAccount !== undefined && forAccount !== bound) return null
  return taken.intent
}

/**
 * `useResumedIntent`, with the verified `account` it was marked for (to send
 * as `forAccount` on automatic writes) and whether the sign-in made the
 * account in this call (`created`). When a caller passes `forAccount` (for
 * example a button keyed by the payments store's account), the hook waits
 * without taking or dropping the stored intent while `forAccount` is null or
 * does not match the bound account.
 */
export function useResumedIntentWithOrigin<K extends SignInIntent['kind']>(
  kind: K,
  forAccount?: string | null
): {
  intent: Extract<SignInIntent, { kind: K }>
  created: boolean
  account: string
} | null {
  const phase = useAuthPhase()
  const bound = useBoundAccount()
  const pathname = usePathname()
  const [taken, setTaken] = useState<{
    intent: Extract<SignInIntent, { kind: K }>
    created: boolean
    account: string
  } | null>(null)
  useEffect(() => {
    if (phase !== 'signed-in' || !bound) return
    if (forAccount !== undefined && forAccount !== bound) return
    // The address the person is on, read from the address bar because the
    // intent was saved with it (`window.location`, as the saves read it).
    // A surface may rename its own address in place (Write's /write/new to
    // /write/l-…, shell/renameAddress.ts); the router's path follows that rename,
    // so it changes with it and only says when to look again.
    const found = takeIntentWithOrigin(kind, window.location.pathname, bound)
    if (found) setTaken(found)
  }, [phase, bound, forAccount, kind, pathname])
  if (!taken || taken.account !== bound) return null
  if (forAccount !== undefined && forAccount !== bound) return null
  return taken
}
