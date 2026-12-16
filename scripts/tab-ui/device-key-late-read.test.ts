// @vitest-environment happy-dom
/**
 * A read of this browser's keys that finishes late changes nothing: after
 * the hook unmounts, or once its scope is another one. Keys read for one
 * scope are never given for the next.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useDeviceKey, type DeviceKey } from '../../hooks/tab/useDeviceKey'
import type { SessionKeyScope } from '../../lib/stellar/v2/tab'
import type { TabServices } from '../../lib/tab-ui/types'

const TAB = 'C'.padEnd(56, 'T')
const READER_A = 'G'.padEnd(56, 'A')
const READER_B = 'G'.padEnd(56, 'B')

type Read = {
  scope: SessionKeyScope
  resolve(keys: unknown[]): void
  reject(error: Error): void
}
let reads: Read[]

function services(): TabServices {
  return {
    config: () => ({ tabContractId: TAB }),
    keyStore: () => ({
      list: (scope: SessionKeyScope) =>
        new Promise((resolve, reject) =>
          reads.push({ scope, resolve, reject })
        ),
    }),
    locksSupported: () => true,
    protectedKeySupport: async () => true,
    reservations: () => ({ storage: () => null }),
    now: () => Date.now(),
  } as unknown as TabServices
}
const key = (publicKey: string) => ({ info: { publicKey, keyIds: [] } })

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const out: { device?: DeviceKey } = {}
const SERVICES = services()

function Probe({ address }: { address: string }) {
  out.device = useDeviceKey(SERVICES, null, null, address)
  return null
}
const show = (address: string) =>
  act(() => root.render(createElement(Probe, { address })))
const settle = () => act(async () => {})

beforeEach(() => {
  reads = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  vi.unstubAllGlobals()
  act(() => root.unmount())
  host.remove()
})

describe('a late read of the device keys', () => {
  it('changes nothing once the page is gone, even when the read fails', async () => {
    show(READER_A)
    reads[0]!.resolve([])
    await settle()
    expect(out.device!.localKeys).toEqual([])
    const late = out.device!.refresh()
    expect(reads).toHaveLength(2)
    act(() => root.unmount())
    // As after a test run's teardown: any state update would throw here.
    vi.stubGlobal('window', undefined)
    reads[1]!.reject(new Error('STORAGE_UNAVAILABLE'))
    await expect(late).resolves.toBeUndefined()
    vi.unstubAllGlobals()
    root = createRoot(host)
  })

  it('a read for an earlier scope never replaces the keys of the current one', async () => {
    show(READER_A)
    expect(reads.map((r) => r.scope.readerAddress)).toEqual([READER_A])
    show(READER_B)
    expect(reads.map((r) => r.scope.readerAddress)).toEqual([
      READER_A,
      READER_B,
    ])
    reads[1]!.resolve([])
    await settle()
    expect(out.device!.localKeys).toEqual([])
    reads[0]!.resolve([key('aa')])
    await settle()
    expect(out.device!.localKeys).toEqual([])
  })
  it('gives no keys for a new scope until its own read lands', async () => {
    show(READER_A)
    reads[0]!.resolve([key('aa')])
    await settle()
    expect(out.device!.localKeys).toEqual([{ publicKey: 'aa', keyIds: [] }])
    show(READER_B)
    expect(out.device!.localKeys).toBeUndefined()
    expect(out.device!.scope?.readerAddress).toBe(READER_B)
    reads[1]!.resolve([key('bb')])
    await settle()
    expect(out.device!.localKeys).toEqual([{ publicKey: 'bb', keyIds: [] }])
  })
})
