// @vitest-environment happy-dom
/**
 * The wallet tip history's reads through the real Convex client (#830), over
 * a stand-in WebSocket that never answers: "Loading your tips…" until the
 * deadline, then the slow notice; "Try again" removes every read from the
 * server's query set and adds it again under a new id, so the retry really
 * asks the server again.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexProvider, ConvexReactClient } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WalletActivity } from '../../components/dashboard/WalletActivity'
import { TIP_HISTORY_READ_DEADLINE_MS } from '../../hooks/convex/useTipActivity'
import { TIP_HISTORY } from '../../lib/copy/tip-history'

vi.mock('@/components/providers/AuthContext', () => ({
  useAuth: () => ({
    user: { _id: 'reader-1' },
    isAuthenticated: true,
    isLoading: false,
  }),
}))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

type Modification =
  | { type: 'Add'; queryId: number; udfPath: string }
  | { type: 'Remove'; queryId: number }

/** Opens at once, records what the client sends, never answers. */
class SilentSocket {
  static sent: { type: string; modifications?: Modification[] }[] = []
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  constructor(readonly url: string) {
    queueMicrotask(() => {
      this.readyState = 1
      this.onopen?.()
    })
  }
  send(data: string) {
    SilentSocket.sent.push(JSON.parse(data))
  }
  close() {
    this.readyState = 3
    queueMicrotask(() => this.onclose?.({ code: 1000, reason: '' }))
  }
}

const READS = [
  'tips:getUserSentTips',
  'tips:getUserReceivedTips',
  'highlightTips:getByTipper',
  'highlightTips:getByAuthor',
  'tabs:getMyTab',
]
const modifications = () =>
  SilentSocket.sent
    .filter((m) => m.type === 'ModifyQuerySet')
    .flatMap((m) => m.modifications ?? [])
const flush = () => act(async () => {})

let client: ConvexReactClient
let root: Root
let container: HTMLElement

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  SilentSocket.sent = []
  client = new ConvexReactClient('https://fixture-830.convex.cloud', {
    webSocketConstructor: SilentSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root.render(
      createElement(ConvexProvider, { client }, createElement(WalletActivity))
    )
  })
  await flush()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  await client.close()
  vi.useRealTimers()
})

describe('wallet tip history over a backend that never answers (#830)', () => {
  it('waits for the deadline, then says it is slow, with Try again', async () => {
    expect(container.textContent).toContain(TIP_HISTORY.loading)
    await act(async () => {
      vi.advanceTimersByTime(TIP_HISTORY_READ_DEADLINE_MS - 1)
    })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toBe(`${TIP_HISTORY.slow}${TIP_HISTORY.retry}`)
  })

  it('Try again removes each read and adds it again under a new id', async () => {
    const first = modifications()
    const added = first.filter((m) => m.type === 'Add')
    expect(added.map((m) => m.udfPath).sort()).toEqual([...READS].sort())
    expect(first.filter((m) => m.type === 'Remove')).toEqual([])

    await act(async () => {
      vi.advanceTimersByTime(TIP_HISTORY_READ_DEADLINE_MS)
    })
    const button = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === TIP_HISTORY.retry
    )!
    await act(async () => button.click())
    await flush()

    const retry = modifications().slice(first.length)
    const removed = retry.filter((m) => m.type === 'Remove')
    const readded = retry.filter(
      (m): m is Extract<Modification, { type: 'Add' }> => m.type === 'Add'
    )
    // Every old subscription goes, then every read comes back with a new id.
    expect(removed.map((m) => m.queryId).sort()).toEqual(
      added.map((m) => m.queryId).sort()
    )
    expect(readded.map((m) => m.udfPath).sort()).toEqual([...READS].sort())
    for (const m of readded)
      expect(added.map((a) => a.queryId)).not.toContain(m.queryId)
    const lastRemove = Math.max(...removed.map((m) => retry.indexOf(m)))
    const firstAdd = Math.min(...readded.map((m) => retry.indexOf(m)))
    expect(lastRemove).toBeLessThan(firstAdd)
    // A new attempt waits again from the start.
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).toContain(TIP_HISTORY.loading)
  })
})
