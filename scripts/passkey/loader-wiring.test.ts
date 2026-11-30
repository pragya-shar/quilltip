/**
 * The screen's wiring of the passkey loader (lib/passkey/loader.ts
 * `startPasskeyLoader`, used by hooks/auth/usePasskeyAuth.ts): no load
 * without WebAuthn, a failed renewal stops the button reading ready, and a
 * return to the tab fetches an ended challenge again.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  startPasskeyLoader,
  type LoadedFlow,
  type VisibilityTarget,
} from '../../lib/passkey/loader'

const tick = () => new Promise((r) => setTimeout(r, 0))

function fakeDoc() {
  const listeners = new Set<() => void>()
  const doc = {
    visibilityState: 'visible',
    addEventListener: vi.fn((_: string, l: () => void) => listeners.add(l)),
    removeEventListener: vi.fn((_: string, l: () => void) =>
      listeners.delete(l)
    ),
    fire(state: string) {
      doc.visibilityState = state
      for (const l of listeners) l()
    },
    listeners,
  }
  return doc as typeof doc & VisibilityTarget
}

function fakeFlow() {
  let fresh = true
  const flow = {
    prepare: vi.fn(async () => {
      fresh = true
      return {}
    }),
    hasFresh: vi.fn(() => fresh),
    run: vi.fn(() => Promise.resolve({ ok: true } as const)),
    dispose: vi.fn(),
    expire() {
      fresh = false
    },
  }
  return flow
}

describe('startPasskeyLoader', () => {
  it('loads nothing and listens to nothing in a browser without WebAuthn', () => {
    const doc = fakeDoc()
    const loadFlow = vi.fn()
    expect(
      startPasskeyLoader({ supported: () => false, doc, loadFlow })
    ).toBeNull()
    expect(loadFlow).not.toHaveBeenCalled()
    expect(doc.addEventListener).not.toHaveBeenCalled()
  })

  it('hands the flow an onStale that stops the button reading ready', async () => {
    const doc = fakeDoc()
    const flow = fakeFlow()
    let onStale: (() => void) | null = null
    const started = startPasskeyLoader({
      supported: () => true,
      doc,
      loadFlow: async (stale) => {
        onStale = stale
        return flow as LoadedFlow
      },
    })!
    await tick()
    expect(started.loader.state()).toBe('ready')
    flow.expire()
    flow.prepare.mockRejectedValueOnce(new Error('offline'))
    onStale!()
    expect(started.loader.state()).toBe('loading')
    await tick()
    expect(started.loader.state()).toBe('failed')
    started.stop()
  })

  it('on return to the tab, fetches an ended challenge again; a hidden tab does nothing', async () => {
    const doc = fakeDoc()
    const flow = fakeFlow()
    const started = startPasskeyLoader({
      supported: () => true,
      doc,
      loadFlow: async () => flow as LoadedFlow,
    })!
    await tick()
    expect(flow.prepare).toHaveBeenCalledTimes(1)
    flow.expire()
    doc.fire('hidden')
    await tick()
    expect(flow.prepare).toHaveBeenCalledTimes(1)
    doc.fire('visible')
    await tick()
    expect(flow.prepare).toHaveBeenCalledTimes(2)
    expect(started.loader.state()).toBe('ready')
    started.stop()
    expect(doc.listeners.size).toBe(0)
    expect(flow.dispose).toHaveBeenCalledTimes(1)
  })
})
