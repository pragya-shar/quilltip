// @vitest-environment happy-dom
/**
 * The other devices' live keys as the real PaymentsEngine publishes them
 * (`balance.otherKeys`), with a stand-in Convex client and signer: only from
 * a reading of exactly the keys the server lists now. Beside an older
 * reading, a key this browser has just made would look like another
 * device's, and a press would stop it.
 */
import { act, createElement as h, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  PaymentsEngine,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import { paymentsStore } from '../../lib/payments/store'
import type { DeviceReading } from '../../lib/payments/live/signer'
import { tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

const server = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const at = Date.now()
  const device = (keyId: number) => ({
    keyId,
    publicKey: `key-${keyId}`,
    validUntilLedger: 1_000_000,
    revoked: false,
  })
  const session = (status: string, keyIds: number[]) => ({
    userId: 'reader-k',
    sessionId: 'session-reader-k',
    accountAddress: 'CREADER',
    network: 'testnet',
    wallet: { address: 'CREADER', verifiedAt: 1 },
    prices: [{ token: 'xlm', usd: 0.127328, at }],
    ledger: { sequence: 100, closedAt: at },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status,
    tokens: [
      {
        token: 'xlm',
        contractId: 'C',
        confirmed: '200000000',
        outstanding: '0',
        available: '200000000',
        availableCents: 254,
      },
    ],
    availableCents: 254,
    pendingCents: 0,
    limits: null,
    devices: keyIds.map(device),
    comparesTips: true,
    recentRequestIds: [],
    onChain: true,
  })
  let now = session('open', [1, 2])
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    read: () => now,
    lists(keyIds: number[], status = 'open') {
      now = session(status, keyIds)
      listeners.forEach((listener) => listener())
    },
    page: { results: [], status: 'Exhausted', loadMore: () => {} },
    auth: { isAuthenticated: true, isLoading: false },
    empty: [] as never[],
  }
})
/** Readings the stand-in signer was asked for, answered by the test. */
const readings = vi.hoisted(
  () => [] as { keyIds: number[]; answer(reading: unknown): void }[]
)

vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => server.auth,
    useQuery: (fn: unknown, args: unknown) => {
      const session = useSyncExternalStore(server.subscribe, server.read)
      if (args === 'skip') return undefined
      const name = getFunctionName(fn as never)
      return name === 'balance:session'
        ? session
        : name === 'balance:acceptedRequests'
          ? server.empty
          : undefined
    },
    usePaginatedQuery: () => server.page,
    useMutation: () => async () => [],
  })
)
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    heldKeyIds: async () => [],
    deviceState: (devices: { keyId: number }[]) =>
      new Promise((answer) =>
        readings.push({ keyIds: devices.map((d) => d.keyId), answer })
      ),
  }),
}))

const ready = (otherKeyIds?: number[]): DeviceReading => ({
  state: 'ready',
  keyId: 1,
  view: 'ready',
  otherKeyIds,
})
const balance = () => paymentsStore.get().balance!
const others = () => balance().otherKeys
const answerLast = (reading: DeviceReading) =>
  act(async () => readings.at(-1)!.answer(reading))
const listed = (keyIds: number[], status?: string) =>
  act(async () => server.lists(keyIds, status))
const readingOf = (keyIds: number[]) =>
  vi.waitFor(() => expect(readings.at(-1)?.keyIds).toEqual(keyIds), {
    timeout: 3000,
  })

let root: Root
let detach: () => void
beforeEach(async () => {
  readings.length = 0
  server.lists([1, 2])
  detach = paymentsStore.attachShell()
  tokenNames('reader-k|session-reader-k')
  paymentsStore.setAuth('signed-in')
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () => root.render(h(PaymentsEngine)))
  await readingOf([1, 2])
})
afterEach(async () => {
  forgetEngineMemory()
  freshWebLocks()
  await act(async () => root.unmount())
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  window.localStorage.clear()
  detach()
  document.body.innerHTML = ''
})

it('not known before the first reading, then the reader and the keys it found', async () => {
  expect(balance().status).toBe('ready')
  expect(others()).toBeUndefined()
  await answerLast(ready([2]))
  expect(others()).toEqual({ readerAddress: 'CREADER', keyIds: [2] })
})

it('a reading that found none is an empty list; one that could not tell is not known', async () => {
  await answerLast(ready([]))
  expect(others()).toEqual({ readerAddress: 'CREADER', keyIds: [] })
  await listed([1])
  await readingOf([1])
  await answerLast({ state: 'checking', keyId: null, view: 'unchecked' })
  expect(others()).toBeUndefined()
})

it('the keys change: nothing is known until the new list itself was read', async () => {
  await answerLast(ready([2]))
  // This browser's new key 3 is listed. The reading before it knew no 3.
  await listed([1, 2, 3])
  expect(others()).toBeUndefined()
  await readingOf([1, 2, 3])
  expect(others()).toBeUndefined()
  await answerLast(ready([2]))
  expect(others()).toEqual({ readerAddress: 'CREADER', keyIds: [2] })
})

it('an answer to the earlier list that comes late says nothing of the new one', async () => {
  const first = readings.at(-1)!
  await listed([1, 2, 3])
  await readingOf([1, 2, 3])
  await act(async () => first.answer(ready([2, 3])))
  expect(others()).toBeUndefined()
})

it('a balance being withdrawn names no other device', async () => {
  await answerLast(ready([2]))
  await listed([1, 2], 'closing')
  expect(balance().status).toBe('closing')
  expect(others()).toBeUndefined()
  // Nor once the keys are read again.
  await answerLast(ready([2]))
  expect(others()).toBeUndefined()
})

it('the same keys read again are the same list, so nothing is drawn anew', async () => {
  await answerLast(ready([2]))
  const before = others()
  await listed([1, 2])
  const count = readings.length
  if (count > 1) await answerLast(ready([2]))
  expect(others()).toBe(before)
})
