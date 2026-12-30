// @vitest-environment happy-dom
/**
 * The money sheets' double-tap guard (`hooks/addMoney/useSettlingPresses`):
 * a sheet that opens in another one's place holds pointer clicks for the
 * time it asks for as it opens, and no change of its content ends that hold
 * early.
 */
import { act, createElement, useLayoutEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FRESH_MS } from '@/hooks/addMoney/useFreshAction'
import {
  AFTER_PRESS_MS,
  SETTLE_MS,
  useSettlingPresses,
} from '@/hooks/addMoney/useSettlingPresses'
import { AskButton } from '@/components/pocket/money/AskButton'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

/** The page's clock, as the guard reads it. */
let clock = 0
let root: Root
let host: HTMLDivElement
let pressed = 0
let left = 0

type Props = {
  step: string
  openingMs?: number
  leaving?: boolean
  alone?: boolean
  still?: boolean
}
function Sheet({ step, openingMs, leaving, alone, still }: Props) {
  const ref = useSettlingPresses<HTMLDivElement>(
    step,
    openingMs,
    leaving,
    alone,
    still
  )
  return createElement(
    'div',
    { ref },
    createElement(
      'button',
      { onClick: () => (pressed += 1), 'data-asks': '' },
      step
    ),
    createElement('button', { onClick: () => (left += 1) }, 'Not now')
  )
}

const show = (
  step: string,
  at: number,
  openingMs?: number,
  leaving = false,
  alone = false,
  still = false
) => {
  clock = at
  return act(() =>
    root.render(
      createElement(Sheet, { step, openingMs, leaving, alone, still })
    )
  )
}

/** A finger's press on the page at `at`, before the sheet is there. */
function pressBefore(at: number) {
  clock = at
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  document.body.dispatchEvent(new Event('pointerup', { bubbles: true }))
}

type By = 'pointer' | 'key' | 'assistive'
/** A click on the sheet's button made at `at`: a pointer's, a key's, or one
 * of assistive technology. A busy page handles it later, at `handled`. */
function click(
  at: number,
  by: By = 'pointer',
  handled = at,
  timeStamp = at,
  button = host.querySelector('button')!
) {
  clock = handled
  const send = (type: string, detail: number) => {
    const event = new MouseEvent(type, { bubbles: true, detail })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    button.dispatchEvent(event)
  }
  if (by === 'pointer') send('pointerup', 0)
  else if (by === 'key')
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
  send('click', by === 'pointer' ? 1 : 0)
}
/** The same click on "Not now" beside it. */
const leave = (at: number, by?: By) =>
  click(at, by, at, at, host.querySelectorAll('button')[1]!)

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  pressed = 0
  left = 0
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('a sheet that opens in another one’s place', () => {
  it('holds pointer clicks for the time it asks for, also once its review draws, and then lets them through', async () => {
    pressBefore(10_000)
    await show('checking', 10_020, SELF_CLOSE_HOLD_MS)
    await show('review', 10_100, SELF_CLOSE_HOLD_MS)
    click(10_100 + SETTLE_MS + 50)
    click(10_020 + SELF_CLOSE_HOLD_MS - 1)
    expect(pressed).toBe(0)
    click(10_020 + SELF_CLOSE_HOLD_MS)
    expect(pressed).toBe(1)
  })

  it('holds a review that draws late in that time for the usual time more', async () => {
    pressBefore(20_000)
    await show('checking', 20_020, SELF_CLOSE_HOLD_MS)
    await show('review', 20_900, SELF_CLOSE_HOLD_MS)
    click(20_900 + SETTLE_MS - 1)
    expect(pressed).toBe(0)
    click(20_900 + SETTLE_MS)
    expect(pressed).toBe(1)
  })

  it('lets a key press through', async () => {
    pressBefore(30_000)
    await show('review', 30_020, SELF_CLOSE_HOLD_MS)
    click(30_050, 'key')
    expect(pressed).toBe(1)
  })

  it('asks for the longer time only as it opens: later changes hold for the usual time', async () => {
    await show('checking', 40_000, SELF_CLOSE_HOLD_MS)
    const at = 40_000 + SELF_CLOSE_HOLD_MS + AFTER_PRESS_MS
    pressBefore(at)
    await show('review', at + 20, SELF_CLOSE_HOLD_MS)
    click(at + 20 + SETTLE_MS - 1)
    expect(pressed).toBe(0)
    click(at + 20 + SETTLE_MS)
    expect(pressed).toBe(1)
  })
})

describe('a sheet that opens by itself', () => {
  it('holds pointer clicks for the usual time after a press, as before', async () => {
    pressBefore(50_000)
    await show('review', 50_020)
    click(50_020 + SETTLE_MS - 1)
    expect(pressed).toBe(0)
    click(50_020 + SETTLE_MS)
    expect(pressed).toBe(1)
  })
})

describe('a busy page', () => {
  const opened = 55_020
  const end = opened + SETTLE_MS
  beforeEach(async () => {
    pressBefore(55_000)
    await show('review', opened)
  })

  it('a press made in the hold does nothing, however late it is handled', () => {
    click(opened + 100, 'pointer', end + 300)
    click(end - 1, 'pointer', end + 2_000)
    // Made before the sheet was there: it was meant for what was under it.
    click(opened - 10, 'pointer', end + 1)
    expect(pressed).toBe(0)
  })

  it('a press made after the hold works, handled at once or late', () => {
    click(end, 'pointer', end + 1)
    click(end + 50, 'pointer', end + 1_500)
    expect(pressed).toBe(2)
  })

  it('a key press works, however late it is handled', () => {
    click(opened + 100, 'key', end + 2_000)
    expect(pressed).toBe(1)
  })

  it('a time no press can have counts as the time it is handled', () => {
    for (const none of [0, end + 9_999]) {
      click(end - 1, 'pointer', end - 1, none)
      expect(pressed).toBe(0)
      click(end, 'pointer', end, none)
      expect(pressed).toBe(1)
      pressed = 0
    }
  })
})

describe('a wait that offers a way out and ends by itself', () => {
  /** A wait from 60_000, its way out from 80_000, its end at 90_000. */
  async function wait(leaving: boolean, end = 90_000) {
    await show('preparing', 60_000)
    await show('preparing', end - 10_000, undefined, leaving)
    await show('review', end)
  }

  it('holds a press that was on its way to that button, with no press before it', async () => {
    await wait(true)
    click(90_050)
    click(90_000 + SELF_CLOSE_HOLD_MS - 1)
    expect(pressed).toBe(0)
    click(90_000 + SELF_CLOSE_HOLD_MS)
    expect(pressed).toBe(1)
  })

  it('lets a key press through', async () => {
    await wait(true)
    click(90_050, 'key')
    expect(pressed).toBe(1)
  })

  it('holds once: the change after it is as any other', async () => {
    await wait(true)
    await show('wallets', 95_000)
    click(95_010)
    expect(pressed).toBe(1)
  })

  it('holds nothing when it offered no way out', async () => {
    await wait(false, 190_000)
    click(190_050)
    expect(pressed).toBe(1)
  })
})

describe('a sheet at rest that the server can change', () => {
  // Each case long after the presses of the one before it.
  let at = 300_000
  beforeEach(() => {
    at += 100_000
  })
  const change = async (pressedBefore?: number) => {
    await show('one step', at - 60_000, undefined, false, true)
    if (pressedBefore) pressBefore(at - pressedBefore)
    await show('two steps', at, undefined, false, true)
  }

  it('holds a press that was meant for the content before it', async () => {
    await change()
    click(at + SELF_CLOSE_HOLD_MS - 1)
    expect(pressed).toBe(0)
    click(at + SELF_CLOSE_HOLD_MS)
    expect(pressed).toBe(1)
  })

  it('holds nothing as it opens', async () => {
    await show('one step', at, undefined, false, true)
    click(at + 1)
    expect(pressed).toBe(1)
  })

  it('holds for the usual time after a press of the reader', async () => {
    await change(100)
    click(at + SETTLE_MS - 1)
    expect(pressed).toBe(0)
    click(at + SETTLE_MS)
    expect(pressed).toBe(1)
  })

  it('holds a key press and one of assistive technology as well', async () => {
    await change()
    for (const by of ['key', 'assistive'] as const) {
      click(at + 50, by)
      click(at + SELF_CLOSE_HOLD_MS - 1, by, at + 5_000)
      expect(pressed, by).toBe(0)
    }
    click(at + SELF_CLOSE_HOLD_MS, 'key')
    expect(pressed).toBe(1)
  })

  it('holds no key press after content that offered no button', async () => {
    await show('reading', at - 60_000, undefined, true, false)
    await show('one step', at, undefined, false, true)
    click(at + 50, 'key')
    click(at + 60, 'assistive')
    expect(pressed).toBe(2)
    // A finger can have been on its way to the sheet's Close.
    click(at + 70)
    expect(pressed).toBe(2)
  })

  it('holds a Space that went down before the change and comes up after it', async () => {
    await show('one step', at - 60_000, undefined, false, true)
    clock = at - 50
    host
      .querySelector('button')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    await show('two steps', at, undefined, false, true)
    click(at + 50, 'assistive')
    expect(pressed).toBe(0)
  })

  it.each(['key', 'assistive'] as const)(
    'holds nothing where the reader’s own press brought the change: %s',
    async (by) => {
      await show('one step', at - 60_000, undefined, false, true)
      click(at - 100, by)
      await show('two steps', at, undefined, false, true)
      click(at + 1, by)
      expect(pressed).toBe(2)
    }
  )
})

/** Clicks the sheet's button from a layout effect of the sheet's parent: in
 * the commit that puts the sheet in the page, after the sheet's own layout
 * effects and before any effect that runs later. No press can be earlier. */
function ClickAtOnce({ at, children }: { at: number; children?: ReactNode }) {
  useLayoutEffect(() => {
    click(at)
  }, [at])
  return children
}

describe('the first frame of a sheet', () => {
  it('holds a click made as the sheet is put in the page, before any later effect', async () => {
    pressBefore(900_000)
    clock = 900_020
    await act(() =>
      root.render(
        createElement(
          ClickAtOnce,
          { at: 900_020 },
          createElement(Sheet, { step: 'review' })
        )
      )
    )
    expect(pressed).toBe(0)
    click(900_020 + SETTLE_MS - 1)
    expect(pressed).toBe(0)
    click(900_020 + SETTLE_MS)
    expect(pressed).toBe(1)
  })
})

describe('content that keeps its place as such a wait ends', () => {
  // Each case long after the presses of the one before it.
  let at = 1_000_000
  beforeEach(() => {
    at += 100_000
  })
  /** The wait and what takes its place at `at`: whether each stands still. */
  async function wait(waits: boolean, comes: boolean) {
    await show('preparing', at - 30_000, undefined, false, false, waits)
    await show('preparing', at - 10_000, undefined, true, false, waits)
    await show('review', at, undefined, false, false, comes)
  }

  it('lets the way out through at once, and holds the button that asks', async () => {
    await wait(true, true)
    click(at + 50)
    leave(at + 50)
    expect(left).toBe(1)
    click(at + SETTLE_MS + 50)
    click(at + SELF_CLOSE_HOLD_MS - 1)
    expect(pressed).toBe(0)
    click(at + SELF_CLOSE_HOLD_MS)
    expect(pressed).toBe(1)
  })

  it.each(['key', 'assistive'] as const)(
    'lets a press of this kind through to both: %s',
    async (by) => {
      await wait(true, true)
      click(at + 50, by)
      leave(at + 60, by)
      expect([pressed, left]).toEqual([1, 1])
    }
  )

  it.each([
    ['the wait', false, true],
    ['what comes after it', true, false],
  ] as const)(
    'holds the whole sheet when %s stood elsewhere',
    async (_, waits, comes) => {
      await wait(waits, comes)
      click(at + 50)
      leave(at + SELF_CLOSE_HOLD_MS - 1)
      expect([pressed, left]).toEqual([0, 0])
      click(at + SELF_CLOSE_HOLD_MS)
      leave(at + SELF_CLOSE_HOLD_MS)
      expect([pressed, left]).toEqual([1, 1])
    }
  )

  it('still holds the whole sheet for the usual time on the heels of a press', async () => {
    await show('preparing', at - 30_000, undefined, true, false, true)
    pressBefore(at - 100)
    await show('review', at, undefined, false, false, true)
    leave(at + SETTLE_MS - 1)
    expect(left).toBe(0)
    leave(at + SETTLE_MS)
    expect(left).toBe(1)
    click(at + SELF_CLOSE_HOLD_MS - 1)
    expect(pressed).toBe(0)
  })

  it('holds once: the change after it is as any other', async () => {
    await wait(true, true)
    await show('wallets', at + 5_000, undefined, false, false, true)
    click(at + 5_010)
    expect(pressed).toBe(1)
  })

  // The cases above press a stand-in. This one is the button the sheets draw,
  // which holds a new press for a shorter time by itself.
  it.each([
    ['by the end of a wait that could be left', true, 0],
    ['not by the end of one that could not (control)', false, 1],
  ] as const)(
    'holds the button of a money step past its own hold: %s',
    async (_, leaving, asked) => {
      function Review({ busy }: { busy: boolean }) {
        const ref = useSettlingPresses<HTMLDivElement>(
          busy ? 'preparing' : 'review',
          undefined,
          busy && leaving,
          false,
          true
        )
        return createElement(
          'div',
          { ref },
          createElement(AskButton, {
            asks: 'review|1',
            loading: busy,
            onClick: () => (pressed += 1),
            children: 'Withdraw 1 XLM',
          })
        )
      }
      const draw = async (busy: boolean, when: number) => {
        clock = when
        await act(async () => {
          root.render(createElement(Review, { busy }))
        })
        // Its own hold starts with the frame that draws it.
        await act(
          () =>
            new Promise<void>((drawn) => requestAnimationFrame(() => drawn()))
        )
      }
      await draw(true, at - 10_000)
      await draw(false, at)
      click(at + FRESH_MS + 300)
      expect(pressed).toBe(asked)
      click(at + SELF_CLOSE_HOLD_MS)
      expect(pressed).toBe(asked + 1)
    }
  )
})
