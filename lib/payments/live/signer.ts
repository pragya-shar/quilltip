/**
 * This browser's balance signer: the session key in IndexedDB, the local
 * ledger, and the send of one tip. Loaded with `import()` by the payments
 * provider once a signed-in reader has a balance, so no route's first load
 * carries the Stellar SDK, the key store or IndexedDB code (scripts/perf).
 * No wallet is loaded or asked: a balance tip needs only the verified
 * address, this device's key and the server.
 */
import {
  commitAcceptedTip,
  createLocalLedger,
  createSessionKeyStore,
  signTabTip,
  tabConfig,
  type SessionKeyScope,
} from '@/lib/stellar/v2/tab'
import { noteSeenKeyIds, seenKeyIds } from '@/lib/tab-ui/device-memory'
import { deviceKeyView, type DeviceKeyView } from '@/lib/tab-ui/key-plan'
import { keysThatCount, sentKeyRequests } from '@/lib/addMoney/keyRequests'
import { retireAfterBind } from '@/lib/addMoney/retire'
import { crossTabLocksSupported } from '@/lib/browser/crossTabLock'
import { scopeKeysBound } from '@/lib/addMoney/keyReservation'
import type { OutboxEntry } from '../outbox'
import { sendBalanceTip, type BalanceTipDeps } from '../tip'

/** Ledgers close about every 5 seconds. */
const LEDGER_MS = 5_000

export type ServerDevice = {
  keyId: number
  publicKey: string | null
  validUntilLedger: number
  revoked: boolean
}

export type DeviceReading = {
  state: 'ready' | 'checking' | 'needs-setup' | 'unavailable'
  keyId: number | null
  view: DeviceKeyView['kind']
}

/**
 * The balance's device state for a key view. `unchecked` (an approval is
 * held but no ledger was read to check its end) and `pending` (a request
 * that registers this device's key was sent and is being confirmed) wait
 * as `checking`: they never ask for a new approval and never sign.
 */
export function deviceReading(view: DeviceKeyView): DeviceReading {
  if (view.kind === 'ready')
    return { state: 'ready', keyId: view.keyId, view: view.kind }
  if (view.kind === 'storage-unavailable')
    return { state: 'unavailable', keyId: null, view: view.kind }
  if (view.kind === 'unchecked' || view.kind === 'pending')
    return { state: 'checking', keyId: null, view: view.kind }
  return { state: 'needs-setup', keyId: null, view: view.kind }
}

export type Signer = {
  scope: SessionKeyScope
  /** This device's key against the server's list, at the indexer's ledger. */
  deviceState(
    devices: ServerDevice[],
    ledger: { sequence: number; closedAt: number } | null,
    now: number
  ): Promise<DeviceReading>
  send(
    entry: OutboxEntry,
    keyId: number,
    deps: Omit<BalanceTipDeps, 'sign' | 'commit'>
  ): ReturnType<typeof sendBalanceTip>
  /** The on-chain key ids this browser holds for this reader. */
  heldKeyIds(): Promise<number[]>
  /**
   * Once a key this browser sent is bound: stops the older keys in
   * Quilltip and deletes them here. Resolves the key ids stopped.
   */
  retireAfterBind?(stop: (keyId: number) => Promise<unknown>): Promise<number[]>
}

export function createSigner(readerAddress: string): Signer {
  const config = tabConfig()
  const scope: SessionKeyScope = {
    tabContractId: config.tabContractId,
    readerAddress,
  }
  const keys = createSessionKeyStore()
  const ledger = createLocalLedger()
  const signing = {
    keys,
    ledger,
    networkPassphrase: config.networkPassphrase,
    tabContractId: config.tabContractId,
    readerAddress,
  }
  return {
    scope,
    async deviceState(devices, clock, now) {
      // Without a lock across tabs, two tabs could run one tip: no tip is
      // sent from this browser (the send queue's rule 5).
      if (!crossTabLocksSupported())
        return {
          state: 'unavailable',
          keyId: null,
          view: 'storage-unavailable',
        }
      try {
        const bound = await keys.bindKeyIds(
          scope,
          devices.map((d) => ({ keyId: d.keyId, publicKey: d.publicKey }))
        )
        const held = await keys.list(scope)
        // A setup of this page whose key is now bound ends here too.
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
        const currentLedger = clock
          ? clock.sequence +
            Math.max(0, Math.floor((now - clock.closedAt) / LEDGER_MS))
          : null
        // A key prepared for a request never sent counts as nothing.
        const counted = keysThatCount(
          held.map((k) => k.info),
          sentKeyRequests(scope.tabContractId, scope.readerAddress),
          now
        )
        const view = deviceKeyView({
          serverKeys: devices,
          localKeys: counted,
          currentLedger,
          seenKeyIds: seenKeyIds(scope.tabContractId, scope.readerAddress),
        })
        return deviceReading(view)
      } catch (error) {
        // Storage this browser cannot give (no IndexedDB, or one it refuses
        // with a SecurityError) is unavailable. Any other failed read,
        // InvalidStateError among them (IndexedDB also throws it in passing
        // states), is one read: the device reads as being checked, never
        // as unable to tip, and it is read again (PaymentsEngine).
        return storageRefused(error)
          ? { state: 'unavailable', keyId: null, view: 'storage-unavailable' }
          : { state: 'checking', keyId: null, view: 'unchecked' }
      }
    },
    async heldKeyIds() {
      return (await keys.list(scope)).flatMap((k) => k.info.keyIds)
    },
    retireAfterBind(stop) {
      return retireAfterBind({ scope, store: keys, stop, now: Date.now() })
    },
    send(entry, keyId, deps) {
      return sendBalanceTip(entry, keyId, {
        ...deps,
        sign: (prepared) => signTabTip(prepared, signing),
        commit: async (accepted) => {
          await commitAcceptedTip(accepted, signing)
        },
      })
    },
  }
}

/**
 * Whether a failed key-store read means this browser has no storage. The
 * tab database wraps what the browser threw (`TabClientError`, with the
 * browser's error as its cause), so the causes are read too.
 */
export function storageRefused(error: unknown): boolean {
  if (typeof globalThis.indexedDB === 'undefined') return true
  let current = error
  for (let depth = 0; depth < 5 && current; depth++) {
    if ((current as { name?: unknown }).name === 'SecurityError') return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}
