/**
 * The fixture session shared by the tab UI pages (`/` and `/dialog`): the
 * state id and session from the query, the stand-in services, and the
 * browser key store put into the scenario's state with the real tab library
 * before anything renders.
 */
import { useSyncExternalStore } from 'react'
import {
  TAB_DB_NAME,
  closeTabDb,
  createSessionKeyStore,
} from '../../../lib/stellar/v2/tab'
import { noteSeenKeyIds } from '../../../lib/tab-ui/device-memory'
import { supportsEd25519WithRetry } from '../key-support'
import { FIXTURE_READER, FIXTURE_TAB } from './constants'
import { supportCheckFaults } from './key-store'
import { traceKeyCalls } from './key-steps'
import { SCENARIOS, type DeviceSetup } from './scenarios'
import { createFixtureServices } from './services'

/**
 * The page's start-up steps and when each ran (ms since navigation). When
 * the page is late, `e2e/fixtures/tab-ui/ready.ts` prints them (#658).
 */
const boot: { step: string; ms: number }[] = []
;(window as unknown as { __tabFixtureBoot: typeof boot }).__tabFixtureBoot =
  boot
export function noteBoot(step: string) {
  boot.push({ step, ms: Math.round(performance.now()) })
}
noteBoot('script')

export const params = new URLSearchParams(location.search)
export const stateId = params.get('state') ?? 'home-no-tab'
let session = params.get('session')
const fresh = !session
if (!session) {
  // A reload keeps the session (and its backend state).
  session = `${stateId}-${crypto.randomUUID().slice(0, 8)}`
  params.set('session', session)
  history.replaceState(null, '', `?${params}`)
}
export const scenario = SCENARIOS.get(stateId)
const scope = { tabContractId: FIXTURE_TAB, readerAddress: FIXTURE_READER }

/** A fresh session starts with an empty key store and no device notes. */
async function clearDevice() {
  closeTabDb()
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(TAB_DB_NAME)
    const done = (event: Event) => {
      noteBoot(`key store deleted (${event.type})`)
      resolve()
    }
    request.onsuccess = request.onerror = request.onblocked = done
  })
  for (const key of Object.keys(localStorage))
    if (key.startsWith('quilltip-tab')) localStorage.removeItem(key)
  sessionStorage.removeItem('quilltip-tab-pending-operation')
}

export async function seedDevice(kind: DeviceSetup) {
  noteBoot(`device setup: ${kind}`)
  // Each WebCrypto call and key store write is a step too (#658).
  const untrace = traceKeyCalls(noteBoot)
  try {
    await setUpDevice(kind)
    // A #700 state's ready keys, made here, before any timed step.
    await services.prepareKeyStep(noteBoot)
  } finally {
    untrace()
  }
  // In a #700 state the key calls stay traced, so a failed wait can name
  // the call that did not settle.
  if (scenario?.keyStep) traceKeyCalls(services.noteKeyCall)
  noteBoot('device ready')
}

async function setUpDevice(kind: DeviceSetup) {
  if (fresh && kind !== 'storage-blocked') await clearDevice()
  if (kind === 'storage-blocked') {
    Object.defineProperty(window, 'indexedDB', { value: undefined })
    return
  }
  if (kind === 'none') return
  const post = (body: unknown) => {
    noteBoot('seed request sent')
    return fetch(
      `/api/seed-device?session=${encodeURIComponent(session!)}&state=${encodeURIComponent(stateId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    ).then((r) => {
      noteBoot('seed request answered')
      return r.json() as Promise<{ keyId: number | null; again?: boolean }>
    })
  }
  // An in-page key (#764) is made the way browsers without a protected key
  // made one before: fixtures may force it, the product may not.
  const inPage = kind === 'in-page' || kind === 'in-page-expired'
  const store = createSessionKeyStore({ forceFallback: inPage })
  const listed = await store.list(scope)
  noteBoot('key store listed')
  if (listed.length > 0) return
  if (kind === 'gone' || kind === 'other') {
    const random = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, '0')
    ).join('')
    const { keyId } = await post({ kind, publicKey: random })
    if (kind === 'gone' && keyId !== null)
      noteSeenKeyIds(FIXTURE_TAB, FIXTURE_READER, [keyId])
    return
  }
  // The library checks Ed25519 support on its first key and keeps the
  // answer; checking first keeps that check apart in the steps (#658).
  noteBoot('key support check')
  noteBoot(
    `key support checked: ${await supportsEd25519WithRetry({ note: noteBoot })}`
  )
  const key = await store.generate(scope)
  noteBoot('key generated')
  if (kind === 'pending') return
  const { keyId } = await post({
    kind: inPage ? (kind === 'in-page' ? 'ready' : 'expired') : kind,
    publicKey: key.info.publicKey,
    extractable: key.info.extractable,
  })
  if (keyId === null) return
  await store.bindKeyIds(scope, [{ keyId, publicKey: key.info.publicKey }])
  noteBoot('key bound')
  noteSeenKeyIds(FIXTURE_TAB, FIXTURE_READER, [keyId])
  if (kind === 'stopped')
    await store.markUnusable(scope, key.info.publicKey, 'ledger_mismatch')
}

export const services = createFixtureServices({
  session,
  state: stateId,
  keyStep: scenario?.keyStep,
  protectedKeys: scenario?.protectedKeys,
})

/**
 * `myTab=late`: `getMyTab` answers 1.5 s after it is first read, past the tip
 * dialog's wait (#701); `myTab=never`: it never answers. The dialog's own
 * read and the tab section's read are the same query, so both wait.
 */
const myTabTiming = params.get('myTab')
let myTabAnswered = myTabTiming !== 'late' && myTabTiming !== 'never'
let myTabClock: ReturnType<typeof setTimeout> | null = null
const myTabListeners = new Set<() => void>()
function subscribeMyTab(listener: () => void) {
  myTabListeners.add(listener)
  if (myTabTiming === 'late' && !myTabClock) {
    myTabClock = setTimeout(() => {
      myTabAnswered = true
      myTabListeners.forEach((l) => l())
    }, 1500)
  }
  return () => {
    myTabListeners.delete(listener)
  }
}
const useMyTabAnswered = () =>
  useSyncExternalStore(subscribeMyTab, () => myTabAnswered)
const useBackendMyTab = services.useMyTab
function useFixtureMyTab() {
  const answered = useMyTabAnswered()
  const tab = useBackendMyTab()
  return answered ? tab : undefined
}
services.useMyTab = useFixtureMyTab
// The tip dialog reads `getMyTab` through `convex/react` (the v2 tip
// fixture's stand-in), before the tab code loads: the same answer.
;(window as unknown as { __fixtureUseMyTab: () => unknown }).__fixtureUseMyTab =
  () => services.useMyTab()
;(window as unknown as { tabFixture: unknown }).tabFixture = {
  snapshot: services.snapshot,
  /** The operations' key store calls, and the keys this browser holds (#700). */
  keyStepLog: () => services.keyStepLog,
  keyCalls: () => services.keyCalls,
  /** The next `count` support checks after the stalled one reject (#905). */
  rejectSupportChecks: (count: number) => {
    supportCheckFaults.reject = count
  },
  localKeys: async () =>
    (await services.keyStore().list(scope)).map((k) => k.info.publicKey),
  control: (patch: Record<string, unknown>) =>
    fetch(`/api/control?session=${encodeURIComponent(session!)}`, {
      method: 'POST',
      body: JSON.stringify({ patch }),
    }),
}
