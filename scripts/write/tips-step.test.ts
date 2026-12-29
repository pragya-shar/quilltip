// @vitest-environment happy-dom
/**
 * The Tips step as the writer meets it, with the account's record and the
 * registrar as stand-ins.
 */
import { createElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  registration: undefined as unknown,
  calls: 0,
  outcome: null as unknown,
  signal: null as AbortSignal | null,
}))
vi.mock('convex/react', async () => {
  const { getFunctionName } = await import('convex/server')
  const { answeredBy, followable } = await import('./query-answers')
  type Record = {
    v2Enabled: boolean
    registration: { status: string } | null
    submission: { status: string; needsReview: boolean } | null
  }
  // As publishing.registrationState derives it from the same record.
  const stateOf = (r: Record | undefined | null) => {
    if (r === undefined) return undefined
    if (r === null) return null
    if (!r.v2Enabled) return { state: 'unavailable', published: true }
    if (r.registration?.status === 'REGISTERED')
      return { state: 'registered', published: true, payoutOutdated: false }
    if (r.submission?.needsReview)
      return { state: 'held_for_review', published: true }
    if (r.submission && ['PREPARED', 'SUBMITTED'].includes(r.submission.status))
      return { state: 'pending', published: true }
    return {
      state: 'not_registered',
      published: true,
      next: r.submission ? 'retry' : 'turn_on',
    }
  }
  const useQuery = (ref: never, args?: unknown) => {
    const name = getFunctionName(ref)
    // A wallet writer: no passkey account.
    if (name === 'passkeys:myPasskey') return null
    if (name === 'publishing:registrationState')
      return stateOf(h.registration as Record)
    if (name === 'chain/articles:getRegistration')
      return args === 'skip' ? undefined : h.registration
    return { state: 'verified', address: `G${'A'.repeat(51)}WXYZ` }
  }
  return {
    useQuery,
    // Signed in: the Tips step comes after publishing (the account's own
    // reads go out only with a session).
    useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
    useConvex: () => followable({}),
    useQuery_experimental: answeredBy(useQuery),
    useMutation: () => async () => false,
  }
})
vi.mock('@/components/write/sheets/tips/registerTips', () => ({
  default: async (input: { signal?: AbortSignal }) => {
    h.calls++
    h.signal = input.signal ?? null
    return h.outcome instanceof Promise ? await h.outcome : h.outcome
  },
}))

import {
  canShareSheet,
  copyLink,
  shareArticle,
  shownAddress,
} from '@/lib/drafts/shareArticle'
import { TipsStep } from '@/components/write/sheets/TipsStep'
import { provideRegistrar } from '@/components/write/sheets/tips/registrar'

// As the editor does: the step loads the registrar on the writer's press.
provideRegistrar(() => import('@/components/write/sheets/tips/registerTips'))

const record = (status: string | null, registered = false) => ({
  v2Enabled: true,
  registration: registered ? { status: 'REGISTERED' } : null,
  submission: status
    ? {
        status,
        needsReview: false,
        maxTime: Math.floor(Date.now() / 1000) + 300,
      }
    : null,
})

let root: Root
let host: HTMLElement
const draw = () =>
  act(async () => {
    root.render(
      createElement(TipsStep, {
        articleId: 'a1',
        title: 'The shelf',
        path: '/kim/the-shelf',
        onGo: () => {},
      })
    )
  })
const text = () => host.textContent ?? ''
const button = (name: RegExp) =>
  [...host.querySelectorAll('button')].find((b) =>
    name.test(b.textContent ?? '')
  )
const tick = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })

beforeEach(() => {
  h.calls = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('the Tips step', () => {
  it('three presses make one request, and the way to the article is never disabled', async () => {
    h.registration = record(null)
    let finish!: (value: unknown) => void
    h.outcome = new Promise((resolve) => (finish = resolve))
    await draw()
    await act(async () => {
      button(/Turn on tips/)!.click()
      button(/Turn on tips/)!.click()
    })
    await tick()
    button(/Turn on tips/)?.click()
    await tick()
    expect(h.calls).toBe(1)
    expect(button(/Go to your article/)!.disabled).toBe(false)
    finish({ status: 'cancelled' })
    await tick()
    expect(text()).toContain('Nothing was signed.')
    expect(button(/Try again: turn on tips/)).toBeTruthy()
  })

  it('sent, then the account marks the request failed: tips are off, said so, and the action again', async () => {
    h.registration = record(null)
    h.outcome = { status: 'submitted' }
    await draw()
    await act(async () => button(/Turn on tips/)!.click())
    await tick()
    h.registration = record('SUBMITTED')
    await draw()
    expect(text()).toContain('Checking that tips are on.')
    expect(button(/turn on tips/i)).toBeFalsy()
    for (const status of ['FAILED', 'EXPIRED']) {
      h.registration = record(status)
      await draw()
      expect(text(), status).toContain(
        'Tips are off: the request was sent but not confirmed.'
      )
      expect(button(/Try again: turn on tips/), status).toBeTruthy()
    }
  })

  it('after a reload before signing: says the wallet step was not finished, and offers the action', async () => {
    h.registration = record('PREPARED')
    await draw()
    expect(text()).toContain('The wallet step was not finished')
    expect(button(/Try again: turn on tips/)).toBeTruthy()
  })

  it('leaving the step while it runs stops the request', async () => {
    h.registration = record(null)
    h.outcome = new Promise(() => {})
    await draw()
    await act(async () => button(/Turn on tips/)!.click())
    await tick()
    expect(h.signal?.aborted).toBe(false)
    await act(async () => root.unmount())
    expect(h.signal?.aborted).toBe(true)
    // The teardown draws nothing more.
    root = createRoot(host)
  })

  it('on only once the account says registered', async () => {
    h.registration = record('SUBMITTED')
    await draw()
    expect(text()).not.toContain('On. You keep')
    h.registration = record('CONFIRMED', true)
    await draw()
    expect(text()).toContain('On. You keep 97.5% of every tip.')
  })

  it('published: the address, Copy link, the tips, then the way to the article last', async () => {
    h.registration = record(null)
    await draw()
    const address = host.querySelector('.qt-write-publish__address')
    expect(address?.textContent).toBe(`${location.host}/kim/the-shelf`)
    const names = [...host.querySelectorAll('button')].map((b) =>
      (b.textContent ?? '').trim()
    )
    // No system share sheet here: Copy link is the first action.
    expect(names.includes('Share the line')).toBe(false)
    expect(names.indexOf('Copy article link')).toBe(0)
    expect(names.indexOf('Turn on tips')).toBeGreaterThan(0)
    expect(names.at(-1)).toBe('Go to your article')
  })

  it('never offers to share a line without a chosen passage', async () => {
    Object.defineProperty(navigator, 'share', {
      value: async () => {},
      configurable: true,
    })
    try {
      h.registration = record(null)
      await draw()
      const names = [...host.querySelectorAll('button')].map((b) =>
        (b.textContent ?? '').trim()
      )
      expect(names[0]).toBe('Copy article link')
      expect(names).not.toContain('Share the line')
      expect(names.at(-1)).toBe('Go to your article')
    } finally {
      Reflect.deleteProperty(navigator, 'share')
    }
  })
})

describe('sharing the published article', () => {
  const url = 'https://quilltip.example/kim/the-shelf'

  it('the system share sheet where there is one; closing it is no failure', async () => {
    const shared: unknown[] = []
    expect(
      await shareArticle(
        url,
        { title: 'The shelf', line: null },
        {
          share: async (data) => void shared.push(data),
        }
      )
    ).toBe('shared')
    expect(shared).toEqual([{ title: 'The shelf', url }])
    const closed = Object.assign(new Error('closed'), { name: 'AbortError' })
    expect(
      await shareArticle(
        url,
        { title: 'The shelf', line: null },
        {
          share: () => Promise.reject(closed),
          clipboard: { writeText: () => Promise.reject(new Error('no')) },
        }
      )
    ).toBe('closed')
  })

  it('never copies without a copy press if the share sheet fails', async () => {
    const copied: string[] = []
    const clipboard = {
      writeText: async (text: string) => void copied.push(text),
    }
    for (const platform of [
      { clipboard },
      {
        clipboard,
        share: async () => {
          throw new Error('Unavailable')
        },
      },
    ]) {
      expect(
        await shareArticle(url, { title: 'The shelf', line: null }, platform)
      ).toBe('failed')
    }
    expect(copied).toEqual([])
    expect(shownAddress(url)).toBe('quilltip.example/kim/the-shelf')
  })

  it('shares the line with the link, and copies only the link', async () => {
    const shared: unknown[] = []
    const line = 'It was a good shelf.'
    expect(
      await shareArticle(
        url,
        { title: 'The shelf', line },
        { share: async (data) => void shared.push(data) }
      )
    ).toBe('shared')
    expect(shared).toEqual([{ title: 'The shelf', text: `“${line}”`, url }])
    const copied: string[] = []
    const clipboard = {
      writeText: async (text: string) => void copied.push(text),
    }
    expect(await copyLink(url, { clipboard })).toBe('copied')
    expect(copied).toEqual([url])
    expect(await copyLink(url, {})).toBe('failed')
    expect(canShareSheet({ share: async () => {} })).toBe(true)
    expect(canShareSheet({})).toBe(false)
  })
})
