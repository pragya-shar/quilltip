// @vitest-environment happy-dom
/**
 * Write's buttons that open a wallet or passkey request and come by
 * themselves after a wait, with the hold of `hooks/addMoney/useFreshAction`
 * on them, in their real components:
 * - the passkey writer's tips block: "Approve with passkey" comes once the
 *   request is prepared;
 * - the wallet picker: the wallets' rows come once the list is read.
 * A pointer's press does nothing for `SETTLE_MS` from the frame that draws
 * them, however long the wait was. A key passes, and so does every press on
 * a button that opens no request: the first "Turn on tips", Cancel, an
 * install link, Not now.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WalletOption } from '@/lib/stellar/v2/wallet'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  /** What `useTurnOnTips` answers. */
  tips: {
    state: 'idle' as string,
    run: () => {},
    cancel: () => {},
    retry: () => {},
    closed: false,
    article: 'ok' as const,
    connected: true,
  },
}))

vi.mock('@/hooks/write/passkeyTips', () => ({
  useTurnOnTips: () => h.tips,
  useWriterPasskeyAvailability: () => ({
    registration: true,
    turnOnTips: true,
  }),
}))

const { PasskeyTips } = await import('@/components/write/sheets/PasskeyTips')
const { default: WalletPickerSheet } =
  await import('@/components/write/sheets/WalletPickerSheet')
const { SETTLE_MS } = await import('@/hooks/addMoney/useSettlingPresses')
const { PASSKEY_HINT_MS } = await import('@/lib/passkey/promptWait')
const { resetPresses } = await import('@/system/pressGuard')

/** The page's clock, as the guards read it. */
let clock = 0
let root: Root
let host: HTMLDivElement
let frames = new Map<number, () => void>()
let asked = 0

/** The browser draws a frame at `at`. */
function frame(at: number) {
  clock = at
  const drawn = [...frames.values()]
  frames = new Map()
  act(() => drawn.forEach((draw) => draw()))
}

/** The press that opened the sheet, on the page at `at`. */
function pressBefore(at: number) {
  clock = at
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  document.body.dispatchEvent(new Event('pointerup', { bubbles: true }))
  document.body.dispatchEvent(
    new MouseEvent('click', { bubbles: true, detail: 1 })
  )
}

/** A press on `target` at `at`: a pointer's or a key's. Returns whether the
 * click was held. */
function press(target: Element, at: number, by: 'pointer' | 'key' = 'pointer') {
  clock = at
  const send = (type: string, detail: number) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      detail,
    })
    Object.defineProperty(event, 'timeStamp', { value: at })
    target.dispatchEvent(event)
    return event
  }
  if (by === 'pointer') {
    send('pointerdown', 0)
    send('pointerup', 0)
  } else {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
  }
  // Whether the click reached its target. A link is not followed here.
  let reached = false
  const reach = (event: Event) => {
    reached = true
    event.preventDefault()
  }
  target.addEventListener('click', reach)
  act(() => {
    send('click', by === 'pointer' ? 1 : 0)
  })
  target.removeEventListener('click', reach)
  return !reached
}

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('requestAnimationFrame', (draw: () => void) => {
    frames.set(++asked, draw)
    return asked
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
  resetPresses()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  frames = new Map()
})

afterEach(async () => {
  vi.useRealTimers()
  // The hook notes keys for the whole page: let the task of the last one
  // end.
  await new Promise<void>((done) => setTimeout(done, 0))
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the passkey writer’s tips block', () => {
  let ran = 0
  let cancelled = 0
  let prepared = 0
  const button = () => host.querySelector('button')!

  const show = (state: string, at: number) => {
    clock = at
    h.tips = { ...h.tips, state }
    return act(() =>
      root.render(
        createElement(PasskeyTips, {
          articleId: 'a1',
          registration: null,
          recorded: 'off',
          title: 'A title',
          stage: 'ready',
          retryAccount: async () => true,
        })
      )
    )
  }

  beforeEach(() => {
    ran = 0
    cancelled = 0
    prepared = 0
    h.tips = {
      ...h.tips,
      state: 'idle',
      run: () => (ran += 1),
      cancel: () => (cancelled += 1),
      retry: () => (prepared += 1),
    }
  })

  /** The request, prepared `wait` after the press that asked for it. */
  async function ready(pressed: number, wait: number) {
    pressBefore(pressed)
    await show('checking', pressed + 20)
    frame(pressed + 20)
    await show('ready', pressed + wait)
    frame(pressed + wait)
    expect(button().textContent).toContain('Approve with passkey')
    return pressed + wait
  }

  it.each([200, 700, 950, 1_050, 3_000])(
    'holds an early pair of presses on Approve with passkey and takes one made later, %i ms after the press that prepared the request',
    async (wait) => {
      const drawn = await ready(10_000, wait)
      press(button(), drawn)
      press(button(), drawn + 380)
      expect(ran).toBe(0)
      press(button(), drawn + 420)
      expect(ran).toBe(1)
    }
  )

  it('holds to the last millisecond and no longer', async () => {
    const drawn = await ready(20_000, 3_000)
    press(button(), drawn + SETTLE_MS - 1)
    expect(ran).toBe(0)
    press(button(), drawn + SETTLE_MS)
    expect(ran).toBe(1)
  })

  it('lets a key press through at once', async () => {
    const drawn = await ready(30_000, 3_000)
    press(button(), drawn, 'key')
    expect(ran).toBe(1)
  })

  it('takes a press on the first Turn on tips at once: it opens no request', async () => {
    await show('idle', 40_000)
    frame(40_000)
    expect(button().textContent).toContain('Turn on tips')
    press(button(), 40_000)
    expect(prepared).toBe(1)
    expect(ran).toBe(0)
  })

  it('takes a press on Cancel at once, the moment it comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const drawn = await ready(50_000, 3_000)
    await show('approving', drawn + 1_000)
    frame(drawn + 1_000)
    await act(() => vi.advanceTimersByTime(PASSKEY_HINT_MS))
    const at = drawn + 1_000 + PASSKEY_HINT_MS
    frame(at)
    expect(button().textContent).toContain('Cancel')
    press(button(), at)
    expect(cancelled).toBe(1)
    expect(ran).toBe(0)
  })

  it('holds again when the prompt closed unused and the button opens it once more', async () => {
    const drawn = await ready(60_000, 3_000)
    press(button(), drawn + 420)
    expect(ran).toBe(1)
    await show('approving', drawn + 440)
    await show('ready', drawn + 5_000)
    frame(drawn + 5_000)
    press(button(), drawn + 5_000 + SETTLE_MS - 1)
    expect(ran).toBe(1)
    press(button(), drawn + 5_000 + SETTLE_MS)
    expect(ran).toBe(2)
  })
})

describe('the wallet picker', () => {
  const wallet = (
    id: string,
    access: WalletOption['access']
  ): WalletOption => ({
    id,
    name: id,
    isAvailable: access !== 'not-installed',
    url: `https://${id}.example`,
    access,
    kind: 'extension',
  })
  let connects: string[] = []
  let closed = 0

  /** The picker with a wallet kit of its own. Returns what answers the
   * kit's list. */
  async function picker() {
    let answer: (list: WalletOption[]) => void = () => {}
    const kit = {
      listWallets: () =>
        new Promise<WalletOption[]>((resolve) => (answer = resolve)),
      connect: ({ walletId }: { walletId: string }) => {
        connects.push(walletId)
        // The wallet's window stays open.
        return new Promise<never>(() => {})
      },
      disconnect: async () => {},
    }
    await act(() =>
      root.render(
        createElement(WalletPickerSheet, {
          close: () => (closed += 1),
          props: { kit: kit as never },
        })
      )
    )
    return (list: WalletOption[]) => act(async () => answer(list))
  }

  /** The picker, opened by a press at `opened`, whose list comes `wait`
   * later. Returns the time the rows were drawn. */
  async function listed(opened: number, wait: number, options: WalletOption[]) {
    pressBefore(opened)
    clock = opened + 20
    const answer = await picker()
    frame(opened + 20)
    clock = opened + wait
    await answer(options)
    frame(opened + wait)
    return opened + wait
  }

  /** The open picker's list is read again and comes changed at `at`, with
   * no press. */
  async function listedAgain(at: number, options: WalletOption[]) {
    clock = at
    const answer = await picker()
    await answer(options)
    frame(at)
    return at
  }
  const row = (name?: string) =>
    [...host.querySelectorAll('button.qt-row')].find(
      (b) => !name || b.querySelector('.qt-row__title')?.textContent === name
    )!

  beforeEach(() => {
    connects = []
    closed = 0
    // A desktop: a wallet to install is offered as a link.
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    window.matchMedia = (() => ({ matches: false })) as never
  })

  it.each([200, 700, 950, 1_050, 3_000])(
    'holds an early pair of presses on a wallet and takes one made later, with the list %i ms after the press that opened the picker',
    async (wait) => {
      const drawn = await listed(100_000, wait, [wallet('one', 'installed')])
      press(row(), drawn)
      press(row(), drawn + 380)
      expect(connects).toEqual([])
      press(row(), drawn + 420)
      expect(connects).toEqual(['one'])
    }
  )

  it('holds every wallet’s row, not only the first', async () => {
    const drawn = await listed(110_000, 3_000, [
      wallet('one', 'installed'),
      wallet('two', 'web'),
    ])
    const second = host.querySelectorAll('button.qt-row')[1]!
    press(second, drawn + SETTLE_MS - 1)
    expect(connects).toEqual([])
    press(second, drawn + SETTLE_MS)
    expect(connects).toEqual(['two'])
  })

  it('holds only the row of a wallet found later, not a row already read', async () => {
    const first = await listed(150_000, 3_000, [wallet('one', 'installed')])
    const drawn = await listedAgain(first + 5_000, [
      wallet('one', 'installed'),
      wallet('late', 'web'),
    ])
    press(row('late'), drawn)
    press(row('late'), drawn + SETTLE_MS - 1)
    expect(connects).toEqual([])
    press(row('one'), drawn + SETTLE_MS - 1)
    expect(connects).toEqual(['one'])
  })

  it('takes a press on the row of a wallet found later once its own hold is over', async () => {
    const first = await listed(160_000, 3_000, [wallet('one', 'installed')])
    const drawn = await listedAgain(first + 5_000, [
      wallet('one', 'installed'),
      wallet('late', 'web'),
    ])
    press(row('late'), drawn + SETTLE_MS)
    expect(connects).toEqual(['late'])
  })

  it('holds a row again when a wallet found later moves it to another place', async () => {
    const first = await listed(170_000, 3_000, [
      wallet('one', 'installed'),
      wallet('two', 'web'),
    ])
    // An installed wallet stands before a web wallet: `two` moves down, and
    // `late` comes where `two` was.
    const drawn = await listedAgain(first + 5_000, [
      wallet('one', 'installed'),
      wallet('two', 'web'),
      wallet('late', 'installed'),
    ])
    expect(
      [...host.querySelectorAll('.qt-row__title')].map((t) => t.textContent)
    ).toEqual(['one', 'late', 'two'])
    press(row('two'), drawn + SETTLE_MS - 1)
    expect(connects).toEqual([])
    press(row('two'), drawn + SETTLE_MS)
    expect(connects).toEqual(['two'])
  })

  it('opens no wallet for Enter that went down before the list came and repeats on the first wallet', async () => {
    // Enter is held on the button that opened the picker. The list comes,
    // the focus goes to the first wallet, and the key repeats there.
    clock = 180_000
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
    const drawn = await listed(180_000, 3_000, [wallet('one', 'installed')])
    const repeat = (at: number) => {
      clock = at
      row().dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          repeat: true,
        })
      )
      const click = new MouseEvent('click', { bubbles: true, detail: 0 })
      Object.defineProperty(click, 'timeStamp', { value: at })
      act(() => {
        row().dispatchEvent(click)
      })
    }
    repeat(drawn + 30)
    repeat(drawn + 500)
    expect(connects).toEqual([])

    // The key comes up; its next press is its own.
    clock = drawn + 600
    row().dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Enter', bubbles: true })
    )
    await new Promise<void>((done) => setTimeout(done, 0))
    press(row(), drawn + 700, 'key')
    expect(connects).toEqual(['one'])
  })

  it('lets a key press through at once', async () => {
    const drawn = await listed(120_000, 3_000, [wallet('one', 'installed')])
    press(row(), drawn, 'key')
    expect(connects).toEqual(['one'])
  })

  it('does not hold a link to install a wallet', async () => {
    const drawn = await listed(130_000, 3_000, [
      wallet('one', 'installed'),
      wallet('other', 'not-installed'),
    ])
    const link = host.querySelector('a.qt-row')!
    expect(press(link, drawn)).toBe(false)
    expect(press(row(), drawn)).toBe(true)
  })

  it('takes a press on Not now at once, with no wallet to choose', async () => {
    const drawn = await listed(140_000, 3_000, [
      wallet('other', 'not-installed'),
    ])
    const notNow = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Not now'
    )!
    press(notNow, drawn)
    expect(closed).toBe(1)
  })
})
