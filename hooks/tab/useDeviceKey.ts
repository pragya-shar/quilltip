'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  supportsWebCryptoEd25519,
  type LocalSessionKeyInfo,
  type SessionKeyScope,
} from '@/lib/stellar/v2/tab'
import { noteSeenKeyIds, seenKeyIds } from '@/lib/tab-ui/device-memory'
import { scopeKeysBound } from '@/lib/addMoney/keyReservation'
import { sentKeyRequests, stillConfirming } from '@/lib/addMoney/keyRequests'
import {
  deviceKeyView,
  withKeyProtection,
  type DeviceKeyView,
  type KeyProtection,
} from '@/lib/tab-ui/key-plan'
import type { LedgerClock, MyTab, TabServices } from '@/lib/tab-ui/types'

export type DeviceKey = {
  /** Undefined while the key store loads. */
  view: DeviceKeyView | undefined
  scope: SessionKeyScope | null
  localKeys: LocalSessionKeyInfo[] | null | undefined
  /** Re-reads this browser's keys (after a key operation). */
  refresh(): Promise<void>
  /**
   * Whether this browser can hold a protected key (#764): undefined while
   * it is not known. Read it, not the view, for the lines on an existing
   * in-page key and for offering a new or renewed key.
   */
  protection: KeyProtection
  /**
   * Notes that the key step got PROTECTED_KEY_UNSUPPORTED: this browser
   * cannot hold a protected key, for the rest of this page.
   */
  markUnprotected(): void
}

/**
 * This browser's quick-tip key against `getMyTab().keys`. Binds pending keys
 * to their on-chain ids as soon as Convex lists them (README: `bindKeyIds`
 * after `getMyTab`), and notes the bound ids for the "gone" state.
 */
export function useDeviceKey(
  services: TabServices,
  tab: MyTab | null | undefined,
  clock: LedgerClock | null,
  /** The verified address, used when there is no tab yet. */
  address: string | null,
  /** Stellar RPC could not be reached for the latest ledger. */
  clockFailed = false
): DeviceKey {
  const config = services.config()
  const reader = tab?.readerAddress ?? address
  const scope = useMemo<SessionKeyScope | null>(
    () =>
      config && reader
        ? { tabContractId: config.tabContractId, readerAddress: reader }
        : null,
    [config?.tabContractId, reader] // eslint-disable-line react-hooks/exhaustive-deps
  )
  /** This browser's keys, with the scope they were read for: keys read for
   * an earlier reader never show for the next one. */
  const [read, setRead] = useState<{
    scope: SessionKeyScope
    keys: LocalSessionKeyInfo[] | null
  } | null>(null)
  const localKeys =
    read && scope && read.scope === scope ? read.keys : undefined
  const [protection, setProtection] = useState<KeyProtection>(undefined)
  /** Set by markUnprotected: a later check cannot undo the key step's answer. */
  const unprotected = useRef(false)
  /** The scope this hook reads keys for; null once it unmounts. A read that
   * finishes after the unmount, or for an earlier scope, sets nothing. */
  const reading = useRef<SessionKeyScope | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    reading.current = scope
    return () => {
      reading.current = null
    }
  }, [scope])

  const checkProtection = useCallback(async () => {
    if (unprotected.current) return
    // Without Web Locks no key can be reserved for one page: quick tips are
    // off here as for a browser that cannot protect a key.
    if (!services.locksSupported()) {
      setProtection('unsupported')
      return
    }
    const check = services.protectedKeySupport ?? supportsWebCryptoEd25519
    let answer: KeyProtection
    try {
      answer = (await check()) ? 'supported' : 'unsupported'
    } catch {
      // A failed check is not an answer: quick tips stay offered (#764).
      answer = undefined
    }
    if (!unprotected.current && mounted.current) setProtection(answer)
  }, [services])

  const markUnprotected = useCallback(() => {
    unprotected.current = true
    setProtection('unsupported')
  }, [])

  useEffect(() => {
    void checkProtection()
  }, [checkProtection])

  const refresh = useCallback(async () => {
    if (!scope) return
    let keys: LocalSessionKeyInfo[] | null
    try {
      keys = (await services.keyStore().list(scope)).map((k) => k.info)
    } catch {
      // STORAGE_UNAVAILABLE or CRYPTO_UNAVAILABLE: no key can live here.
      keys = null
    }
    if (reading.current === scope) setRead({ scope, keys })
  }, [scope, services])

  const serverKeyIds = tab?.keys
    .map((k) => `${k.keyId}:${k.publicKey ?? ''}:${k.revoked}`)
    .join(',')
  useEffect(() => {
    if (!scope) return
    if (!tab) {
      void refresh()
      return
    }
    let alive = true
    void (async () => {
      try {
        const bound = await services.keyStore().bindKeyIds(
          scope,
          tab.keys.map((k) => ({ keyId: k.keyId, publicKey: k.publicKey }))
        )
        const held = await services.keyStore().list(scope)
        // A key bound now ends the setup that sent it.
        scopeKeysBound(
          scope.tabContractId,
          scope.readerAddress,
          new Set(
            held
              .filter((k) => k.info.keyIds.length > 0)
              .map((k) => k.info.publicKey.toLowerCase())
          )
        )
        noteSeenKeyIds(
          scope.tabContractId,
          scope.readerAddress,
          [...bound, ...held].flatMap((k) => k.info.keyIds)
        )
        if (alive) setRead({ scope, keys: held.map((k) => k.info) })
      } catch {
        if (alive) setRead({ scope, keys: null })
      }
    })()
    return () => {
      alive = false
    }
  }, [scope, serverKeyIds, services, refresh]) // eslint-disable-line react-hooks/exhaustive-deps

  // Another browser tab may add or stop a key; re-read on focus.
  useEffect(() => {
    const onFocus = () => {
      void refresh()
      // A check that gave no answer runs again; an answer is cached.
      if (protection === undefined) void checkProtection()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh, protection, checkProtection])

  const view = useMemo<DeviceKeyView | undefined>(() => {
    if (tab === undefined || !scope || localKeys === undefined) return undefined
    // Until the first ledger read settles, expiry is not known yet.
    if (!clock && !clockFailed && (tab?.keys.length ?? 0) > 0) return undefined
    const view = withKeyProtection(
      deviceKeyView({
        serverKeys: tab?.keys ?? [],
        localKeys,
        currentLedger: clock?.sequence ?? null,
        seenKeyIds: seenKeyIds(scope.tabContractId, scope.readerAddress),
      }),
      protection
    )
    // A key a request was sent for, from any page, that may still be
    // registered: confirming, with nothing to finish here.
    if (view.kind === 'pending') {
      const now = services.now()
      const sent = sentKeyRequests(
        scope.tabContractId,
        scope.readerAddress,
        services.reservations().storage()
      ).some(
        (r) =>
          !r.approving &&
          stillConfirming(r, now) &&
          (localKeys ?? []).some(
            (k) =>
              k.keyIds.length === 0 && k.publicKey.toLowerCase() === r.publicKey
          )
      )
      if (sent) return { kind: 'pending', sent: true } as const
    }
    return view
  }, [tab, scope, localKeys, clock?.sequence, clockFailed, protection]) // eslint-disable-line react-hooks/exhaustive-deps

  return { view, scope, localKeys, refresh, protection, markUnprotected }
}
