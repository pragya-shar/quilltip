// @vitest-environment happy-dom
/**
 * The hold on one money button that comes by itself
 * (`hooks/addMoney/useFreshAction`): a review that takes the place of a wait
 * holds a pointer's press on its button for `SETTLE_MS` from the frame that
 * draws it, however long the wait was. Cancel is not held by it, a key's and
 * an assistive click pass, and the sheet's own holds stay.
 */
import { act, createElement, useLayoutEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FRESH_MS, useFreshAction } from '@/hooks/addMoney/useFreshAction'
import {
  SETTLE_MS,
  useSettlingPresses,
} from '@/hooks/addMoney/useSettlingPresses'
import { SETTLE_MS as WRITE_SETTLE_MS } from '@/hooks/write/useSettlingPresses'
import { SELF_CLOSE_HOLD_MS, resetPresses } from '@/system/pressGuard'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

/** The page's clock, as the guards read it. */
let clock = 0
let root: Root
let host: HTMLDivElement
let sent = 0
let cancelled = 0
let confirmed = 0
/** The frames asked for and not yet drawn. */
let frames = new Map<number, () => void>()
let asked = 0

type Props = {
  step: string
  shown: string | null
  leaving?: boolean
  /** A figure beside the amount that moves by itself: a price, a fee. */
  figure?: string
}
/** A money sheet as the flows build it: the sheet's own guard around it, the
 * new one on the button that asks the wallet. */
function Sheet({ step, shown, leaving, figure }: Props) {
  const sheet = useSettlingPresses<HTMLDivElement>(step, undefined, leaving)
  const money = useFreshAction<HTMLButtonElement>(shown)
  return createElement(
    'div',
    { ref: sheet },
    step === 'review'
      ? createElement(
          'button',
          { ref: money, 'data-money': '', onClick: () => (sent += 1) },
          createElement('span', null, `${shown ?? 'busy'} ${figure ?? ''}`)
        )
      : null,
    createElement(
      'button',
      { 'data-cancel': '', onClick: () => (cancelled += 1) },
      'Cancel'
    )
  )
}

const AMOUNT = 'review|20'

/** Presses the money button from a layout effect of the sheet's parent: in
 * the commit that puts the sheet in the page, after the sheet's own layout
 * effects and before any effect that runs later. No press can be earlier. */
function PressAtOnce({ at, children }: { at: number; children?: ReactNode }) {
  useLayoutEffect(() => {
    press(at)
  }, [at])
  return children
}
/** A wait with a Close that no guard knows, then the review's money button
 * in the same element. */
function AfterClose({ step }: { step: 'checking' | 'review' }) {
  const sheet = useSettlingPresses<HTMLDivElement>(step)
  const money = useFreshAction<HTMLButtonElement>(
    step === 'review' ? AMOUNT : null
  )
  return createElement(
    'div',
    { ref: sheet },
    step === 'checking'
      ? createElement(
          'button',
          { key: 'one', 'data-cancel': '', onClick: () => (cancelled += 1) },
          'Close'
        )
      : createElement(
          'button',
          {
            key: 'one',
            ref: money,
            'data-money': '',
            onClick: () => (sent += 1),
          },
          createElement('span', null, AMOUNT)
        )
  )
}

/** A button that carries its own guard, which so starts with the button. */
function Ask({
  shown,
  on,
  pressed,
}: {
  shown: string
  on: 'link' | 'money'
  pressed: () => void
}) {
  const ref = useFreshAction<HTMLButtonElement>(shown)
  return createElement(
    'button',
    { ref, [`data-${on}`]: '', onClick: pressed },
    createElement('span', null, shown)
  )
}

/** Two such buttons, one after the other at the same place. */
function TwoOwn({ step }: { step: 'link' | 'review' }) {
  const sheet = useSettlingPresses<HTMLDivElement>(step)
  return createElement(
    'div',
    { ref: sheet },
    step === 'link'
      ? createElement(Ask, {
          key: 'link',
          shown: 'link|GABC',
          on: 'link',
          pressed: () => (confirmed += 1),
        })
      : createElement(Ask, {
          key: 'money',
          shown: AMOUNT,
          on: 'money',
          pressed: () => (sent += 1),
        })
  )
}

/** Two buttons that ask the wallet, one after the other at the same place,
 * each with its own guard: Confirm wallet, then the review's money button.
 * `same`: React keeps one element for both, as it does for two buttons at
 * the same position of a sheet's content. */
function Two({ step, same }: { step: 'link' | 'review'; same: boolean }) {
  const sheet = useSettlingPresses<HTMLDivElement>(step)
  const link = useFreshAction<HTMLButtonElement>(
    step === 'link' ? 'link|GABC' : null
  )
  const money = useFreshAction<HTMLButtonElement>(
    step === 'review' ? AMOUNT : null
  )
  return createElement(
    'div',
    { ref: sheet },
    step === 'link'
      ? createElement(
          'button',
          {
            key: same ? 'one' : 'link',
            ref: link,
            'data-link': '',
            onClick: () => (confirmed += 1),
          },
          'Confirm wallet'
        )
      : createElement(
          'button',
          {
            key: same ? 'one' : 'money',
            ref: money,
            'data-money': '',
            onClick: () => (sent += 1),
          },
          createElement('span', null, AMOUNT)
        )
  )
}

const show = (props: Props, at: number) => {
  clock = at
  return act(() => root.render(createElement(Sheet, props)))
}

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

type Where = 'money' | 'cancel' | 'link'
/** One event on a button, with the time `at` as its own and as the page's.
 * On the money button it goes to the text inside it, as a real press does. */
function send(type: string, at: number, on: Where, detail = 0) {
  clock = at
  const button = host.querySelector(`[data-${on}]`)!
  const event = new MouseEvent(type, { bubbles: true, detail })
  Object.defineProperty(event, 'timeStamp', { value: at })
  ;(button.querySelector('span') ?? button).dispatchEvent(event)
}

/** A press that comes up at `at`: a pointer's (down at `down`), a key's, or
 * one of assistive technology. */
function press(
  at: number,
  {
    on = 'money',
    by = 'pointer',
    down = at,
  }: { on?: Where; by?: 'pointer' | 'key' | 'assistive'; down?: number } = {}
) {
  if (by === 'pointer') {
    send('pointerdown', down, on)
    send('pointerup', at, on)
  } else if (by === 'key') {
    clock = at
    host
      .querySelector(`[data-${on}]`)!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      )
  }
  send('click', at, on, by === 'pointer' ? 1 : 0)
}

/** A sheet opened by a press at `opened`, whose review draws `wait` later, in
 * a frame `late` after that. Returns the time of that frame. */
async function review(opened: number, wait: number, late: number | null = 0) {
  pressBefore(opened)
  await show({ step: 'checking', shown: null }, opened + 20)
  await show({ step: 'review', shown: AMOUNT }, opened + wait)
  if (late === null) return opened + wait
  frame(opened + wait + late)
  return opened + wait + late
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
  sent = 0
  cancelled = 0
  confirmed = 0
  frames = new Map()
})

afterEach(async () => {
  // The hook notes presses for the whole page: end what a case left under
  // way, and let the task of its last key end.
  for (const pointerId of [0, 1, 2]) {
    const event = new Event('pointercancel')
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    window.dispatchEvent(event)
  }
  await new Promise<void>((done) => setTimeout(done, 0))
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a money button that comes by itself', () => {
  it('holds for the time of the sheets’ own guards, in the Pocket and in Write', () => {
    expect(FRESH_MS).toBe(SETTLE_MS)
    expect(FRESH_MS).toBe(WRITE_SETTLE_MS)
  })

  it.each([200, 700, 950, 1_050, 3_000])(
    'holds an early pair of presses and takes one made later, with the review %i ms after the press that opened the sheet',
    async (wait) => {
      const drawn = await review(10_000, wait)
      press(drawn)
      press(drawn + 380)
      expect(sent).toBe(0)
      press(drawn + 420)
      expect(sent).toBe(1)
    }
  )

  it.each([1_050, 3_000])(
    'takes a press on Cancel at once, with the review %i ms after the press that opened the sheet',
    async (wait) => {
      const drawn = await review(20_000, wait)
      press(drawn, { on: 'cancel' })
      expect(cancelled).toBe(1)
      expect(sent).toBe(0)
    }
  )

  it('holds to the last millisecond and no longer', async () => {
    const drawn = await review(30_000, 3_000)
    press(drawn + SETTLE_MS - 1)
    expect(sent).toBe(0)
    press(drawn + SETTLE_MS)
    expect(sent).toBe(1)
  })

  it('counts from the frame that draws the review, when that comes after the content', async () => {
    const drawn = await review(40_000, 3_000, 120)
    expect(drawn).toBe(43_120)
    press(drawn + SETTLE_MS - 1)
    expect(sent).toBe(0)
    press(drawn + SETTLE_MS)
    expect(sent).toBe(1)
  })

  // A busy page: the review is in the page and not yet drawn, and the reader
  // presses what the old picture shows.
  it('holds every pointer’s press until the first frame, however late that comes', async () => {
    const put = await review(50_000, 3_000, null)
    press(put + SETTLE_MS)
    press(put + 470, { down: put + 410 })
    expect(sent).toBe(0)
    frame(put + 500)
    press(put + 500 + SETTLE_MS - 1)
    expect(sent).toBe(0)
    press(put + 500 + SETTLE_MS)
    expect(sent).toBe(1)
  })

  it('counts the hold from a first frame that comes 900 ms after the content', async () => {
    const put = await review(57_000, 3_000, null)
    press(put + 500)
    expect(sent).toBe(0)
    frame(put + 900)
    press(put + 1_250)
    expect(sent).toBe(0)
    press(put + 1_350)
    expect(sent).toBe(1)
  })

  // A hidden page draws no frame and takes no press. Its first frame comes
  // as the reader is back.
  it('counts the hold from the first frame of a page that was hidden for a minute', async () => {
    const put = await review(58_000, 3_000, null)
    const back = put + 60_000
    frame(back)
    press(back + SETTLE_MS - 1)
    expect(sent).toBe(0)
    press(back + SETTLE_MS)
    expect(sent).toBe(1)
  })

  it('takes a press on Cancel before the first frame', async () => {
    const put = await review(59_000, 3_000, null)
    press(put + 10)
    press(put + 500, { on: 'cancel' })
    expect(cancelled).toBe(1)
    expect(sent).toBe(0)
  })

  it('lets an assistive click through before the first frame', async () => {
    const put = await review(52_000, 3_000, null)
    press(put + 10, { by: 'assistive' })
    expect(sent).toBe(1)
  })

  // The focus is on the button already, and the busy page still shows what
  // was there before.
  it('holds a key that goes down before the first frame, and takes a new one from that frame on', async () => {
    const put = await review(53_000, 3_000, null)
    press(put + 10, { by: 'key' })
    press(put + 450, { by: 'key' })
    expect(sent).toBe(0)
    frame(put + 500)
    press(put + 500, { by: 'key' })
    expect(sent).toBe(1)
  })

  it('counts from the content where the page has no frames', async () => {
    vi.stubGlobal('requestAnimationFrame', undefined)
    const put = await review(54_000, 3_000, null)
    press(put + SETTLE_MS - 1)
    expect(sent).toBe(0)
    press(put + SETTLE_MS)
    expect(sent).toBe(1)
  })

  it('holds a button that lost what it asks before its frame from the content, not for ever', async () => {
    const put = await review(56_000, 3_000, null)
    await show({ step: 'review', shown: null }, put + 100)
    expect(frames.size).toBe(0)
    press(put + SETTLE_MS - 1)
    expect(sent).toBe(0)
    press(put + SETTLE_MS)
    expect(sent).toBe(1)
  })

  it('holds a press whose finger went down in the hold and came up after it', async () => {
    const drawn = await review(60_000, 3_000)
    press(drawn + 420, { down: drawn + 330 })
    expect(sent).toBe(0)
    press(drawn + 480, { down: drawn + SETTLE_MS })
    expect(sent).toBe(1)
  })

  it('lets a key press through at once', async () => {
    const drawn = await review(70_000, 3_000)
    press(drawn, { by: 'key' })
    expect(sent).toBe(1)
  })

  it('lets a key press through after a pointer press that it held', async () => {
    const drawn = await review(80_000, 3_000)
    press(drawn)
    expect(sent).toBe(0)
    press(drawn + 50, { by: 'key' })
    expect(sent).toBe(1)
  })

  it('lets an assistive click through at once', async () => {
    const drawn = await review(90_000, 3_000)
    press(drawn, { by: 'assistive' })
    expect(sent).toBe(1)
  })
})

describe('a sheet that opens straight into its review', () => {
  const drawAndPress = (key: string, at: number) => {
    clock = at
    return act(() =>
      root.render(
        createElement(
          PressAtOnce,
          { key, at },
          createElement(Sheet, { step: 'review', shown: AMOUNT })
        )
      )
    )
  }

  it('holds a press made as the first review is put in the page, before any later effect', async () => {
    pressBefore(210_000)
    await drawAndPress('first', 213_000)
    expect(sent).toBe(0)
    frame(213_000)
    press(213_000 + SETTLE_MS - 1)
    expect(sent).toBe(0)
    press(213_000 + SETTLE_MS)
    expect(sent).toBe(1)
  })

  it('holds it again when the sheet is taken away and put back', async () => {
    pressBefore(220_000)
    await drawAndPress('first', 223_000)
    frame(223_000)
    press(223_000 + 420)
    expect(sent).toBe(1)

    await drawAndPress('second', 229_000)
    expect(sent).toBe(1)
    frame(229_000)
    press(229_000 + SETTLE_MS - 1)
    expect(sent).toBe(1)
    press(229_000 + SETTLE_MS)
    expect(sent).toBe(2)
  })
})

describe('what the button would do', () => {
  it('holds again when another amount comes under the same button, and not when the same one is drawn again', async () => {
    const drawn = await review(100_000, 3_000)
    press(drawn + 420)
    expect(sent).toBe(1)

    const changed = drawn + 5_000
    await show({ step: 'review', shown: 'review|25' }, changed)
    frame(changed)
    press(changed + 100)
    press(changed + SETTLE_MS - 1)
    expect(sent).toBe(1)
    press(changed + SETTLE_MS)
    expect(sent).toBe(2)

    const again = changed + 5_000
    await show({ step: 'review', shown: 'review|25' }, again)
    frame(again)
    press(again + 10)
    expect(sent).toBe(3)
  })

  it('holds nothing new when a figure beside the amount moves by itself', async () => {
    const drawn = await review(105_000, 3_000)
    press(drawn + 420)
    expect(sent).toBe(1)

    const moved = drawn + 5_000
    await show({ step: 'review', shown: AMOUNT, figure: '$1.02' }, moved)
    frame(moved)
    expect(host.querySelector('[data-money]')!.textContent).toContain('$1.02')
    press(moved + 10)
    expect(sent).toBe(2)
  })

  it('starts no hold for a button with nothing to ask', async () => {
    pressBefore(110_000)
    await show({ step: 'checking', shown: null }, 110_020)
    await show({ step: 'review', shown: null }, 113_000)
    frame(113_000)
    press(113_000)
    expect(sent).toBe(1)
  })

  it('withdraws the frame it asked for when the button goes', async () => {
    await review(120_000, 3_000, null)
    expect(frames.size).toBe(1)
    await show({ step: 'checking', shown: null }, 124_000)
    expect(frames.size).toBe(0)
  })
})

// Six seconds after the press that opened the sheet: the shell no longer
// takes that press's pointer up for the time of a click with none of its own.
describe('a press that did not end on the button', () => {
  it('is forgotten when the browser cancels it', async () => {
    const drawn = await review(130_000, 6_000)
    send('pointerdown', drawn + 100, 'money')
    send('pointercancel', drawn + 150, 'money')
    send('click', drawn + 600, 'money', 1)
    expect(sent).toBe(1)
  })

  it('is forgotten when the next press begins elsewhere', async () => {
    const drawn = await review(140_000, 6_000)
    send('pointerdown', drawn + 100, 'money')
    send('pointerdown', drawn + 450, 'cancel')
    send('click', drawn + 600, 'money', 1)
    expect(sent).toBe(1)
  })

  it('is forgotten when it ended in a click elsewhere', async () => {
    const drawn = await review(145_000, 6_000)
    press(drawn + 100, { on: 'cancel' })
    expect(cancelled).toBe(1)
    send('click', drawn + 600, 'money', 1)
    expect(sent).toBe(1)
  })

  it('costs the next click one press when that click has no pointer down of its own', async () => {
    const drawn = await review(150_000, 6_000)
    send('pointerdown', drawn + 100, 'money')
    send('click', drawn + 600, 'money', 1)
    expect(sent).toBe(0)
    send('click', drawn + 700, 'money', 1)
    expect(sent).toBe(1)
  })

  it('judges a click with no pointer press of its own by its own time, not by the last pointer up on the page', async () => {
    pressBefore(155_000)
    // The sheet comes too late after that press for its own hold.
    await show({ step: 'checking', shown: null }, 156_500)
    await show({ step: 'review', shown: AMOUNT }, 158_000)
    frame(158_000)
    send('click', 158_000 + SETTLE_MS - 1, 'money', 1)
    expect(sent).toBe(0)
    send('click', 158_000 + SETTLE_MS, 'money', 1)
    expect(sent).toBe(1)
  })
})

describe('a money button that takes the place of another wallet button', () => {
  const cases = [
    { own: false, same: true, up: 100, name: 'one element, up at once' },
    { own: false, same: true, up: 500, name: 'one element, up late' },
    { own: false, same: false, up: 100, name: 'two elements, up at once' },
    { own: false, same: false, up: 500, name: 'two elements, up late' },
    { own: true, same: false, up: 100, name: 'own guards, up at once' },
    { own: true, same: false, up: 500, name: 'own guards, up late' },
  ]
  it.each(cases)(
    'sends nothing for a press that began on Confirm wallet and ended on it: $name',
    async ({ own, same, up }) => {
      const render = (step: 'link' | 'review', at: number) => {
        clock = at
        return act(() =>
          root.render(
            own
              ? createElement(TwoOwn, { step })
              : createElement(Two, { step, same })
          )
        )
      }
      pressBefore(180_000)
      await render('link', 180_020)
      frame(180_020)
      const first = host.querySelector('button')

      // Long after Confirm wallet came: the finger goes down on it, the
      // review takes its place by itself, and the finger comes up.
      send('pointerdown', 185_000, 'link')
      await render('review', 185_050)
      frame(185_050)
      expect(host.querySelector('button') === first).toBe(same)
      send('pointerup', 185_050 + up, 'money')
      send('click', 185_050 + up, 'money', 1)
      expect(sent).toBe(0)
      expect(confirmed).toBe(0)

      press(185_050 + 700)
      expect(sent).toBe(1)
    }
  )
})

describe('a money button that takes the place of a button with no guard', () => {
  it('sends nothing for a press that began on the wait’s Close and ended on it, with the finger up late', async () => {
    const render = (step: 'checking' | 'review', at: number) => {
      clock = at
      return act(() => root.render(createElement(AfterClose, { step })))
    }
    pressBefore(200_000)
    await render('checking', 200_020)
    frame(200_020)
    const first = host.querySelector('button')

    send('pointerdown', 205_000, 'cancel')
    await render('review', 205_050)
    frame(205_050)
    expect(host.querySelector('button')).toBe(first)
    send('pointerup', 205_600, 'money')
    send('click', 205_600, 'money', 1)
    expect(sent).toBe(0)
    expect(cancelled).toBe(0)

    press(205_050 + 700)
    expect(sent).toBe(1)
  })
})

describe('a press that began before the money button took the element under it', () => {
  const render = (step: 'checking' | 'review', at: number) => {
    clock = at
    return act(() => root.render(createElement(AfterClose, { step })))
  }
  /** The wait with its Close, long after the press that opened the sheet.
   * Returns Close's element. */
  const waiting = async (opened: number) => {
    pressBefore(opened)
    await render('checking', opened + 20)
    frame(opened + 20)
    return host.querySelector('button')!
  }
  /** The review's money button takes Close's element at `at`. */
  const reviewed = async (at: number, close: Element) => {
    await render('review', at)
    frame(at)
    expect(host.querySelector('button')).toBe(close)
  }
  /** One event of a finger's press, with the finger's own id: on the
   * button, or beside it on the page. `carries: false`: an engine whose
   * click names no pointer. */
  const finger = (
    type: string,
    at: number,
    pointerId: number,
    { on = 'button', carries = true } = {}
  ) => {
    clock = at
    const event = new MouseEvent(type, {
      bubbles: true,
      detail: type === 'click' ? 1 : 0,
    })
    Object.defineProperties(event, {
      timeStamp: { value: at },
      pointerType: { value: 'touch' },
      ...(carries ? { pointerId: { value: pointerId } } : {}),
    })
    ;(on === 'page'
      ? document.body
      : host.querySelector('button')!
    ).dispatchEvent(event)
  }
  /** Enter or Space goes down or comes up on the button; `keypress`: the
   * character of a key that is down, from which a button makes Enter's
   * click. */
  const key = (
    type: 'keydown' | 'keypress' | 'keyup',
    at: number,
    name: 'Enter' | ' ',
    repeat = false
  ) => {
    clock = at
    host
      .querySelector('button')!
      .dispatchEvent(
        new KeyboardEvent(type, { key: name, bubbles: true, repeat })
      )
  }
  /** The browser's task ends. */
  const later = () => new Promise<void>((done) => setTimeout(done, 0))

  const others = [
    { other: 'no other finger', carries: true },
    { other: 'a second finger beside it', carries: true },
    { other: 'a second finger that the browser cancels', carries: true },
    { other: 'a second finger that comes up just after it', carries: true },
    { other: 'no other finger', carries: false },
    { other: 'a second finger beside it', carries: false },
    { other: 'a second finger that the browser cancels', carries: false },
  ]
  it.each(others)(
    'sends nothing for a finger that went down on Close and comes up on the money button: $other (the click names its pointer: $carries)',
    async ({ other, carries }) => {
      const close = await waiting(300_000)
      finger('pointerdown', 305_000, 1)
      await reviewed(305_050, close)
      if (other !== 'no other finger')
        finger('pointerdown', 305_520, 2, { on: 'page' })
      if (other.endsWith('cancels'))
        finger('pointercancel', 305_550, 2, { on: 'page' })
      finger('pointerup', 305_600, 1)
      if (other.endsWith('after it'))
        finger('pointerup', 305_600, 2, { on: 'page' })
      finger('click', 305_601, 1, { carries })
      expect(sent).toBe(0)
      expect(cancelled).toBe(0)

      press(305_050 + 700)
      expect(sent).toBe(1)
    }
  )

  it.each([true, false])(
    'takes a later press by another finger while one rests on the page since before the review (the click names its pointer: %s)',
    async (carries) => {
      const close = await waiting(310_000)
      finger('pointerdown', 315_000, 1, { on: 'page' })
      await reviewed(315_050, close)
      finger('pointerdown', 315_500, 2)
      finger('pointerup', 315_560, 2)
      finger('click', 315_561, 2, { carries })
      expect(sent).toBe(1)
    }
  )

  it('sends nothing for Space that went down on Close and comes up on the money button', async () => {
    const close = await waiting(320_000)
    key('keydown', 325_000, ' ')
    await reviewed(325_050, close)
    key('keyup', 325_600, ' ')
    send('click', 325_601, 'money', 0)
    expect(sent).toBe(0)

    // The next press of the key is its own.
    await later()
    key('keydown', 326_000, ' ')
    key('keyup', 326_080, ' ')
    send('click', 326_080, 'money', 0)
    expect(sent).toBe(1)
  })

  it('sends nothing for Enter that went down on Close and repeats on the money button', async () => {
    const close = await waiting(330_000)
    key('keydown', 335_000, 'Enter')
    send('click', 335_000, 'cancel', 0)
    expect(cancelled).toBe(1)
    await reviewed(335_050, close)
    key('keydown', 335_500, 'Enter', true)
    send('click', 335_500, 'money', 0)
    key('keydown', 335_533, 'Enter', true)
    send('click', 335_533, 'money', 0)
    expect(sent).toBe(0)

    key('keyup', 335_600, 'Enter')
    await later()
    key('keydown', 335_700, 'Enter')
    send('click', 335_700, 'money', 0)
    expect(sent).toBe(1)
  })

  // Chrome takes a key as two inputs, the key and then its character, and
  // can handle them in two tasks. The button makes Enter's click from the
  // second.
  it('sends nothing for Enter that went down on Close when its keypress comes a task later, on the money button', async () => {
    const close = await waiting(500_000)
    key('keydown', 505_000, 'Enter')
    await later()
    await reviewed(505_020, close)
    key('keypress', 505_030, 'Enter')
    send('click', 505_030, 'money', 0)
    expect(sent).toBe(0)
    expect(cancelled).toBe(0)
  })

  it('sends nothing for a held Enter whose repeats each bring their keypress a task later', async () => {
    const close = await waiting(510_000)
    key('keydown', 515_000, 'Enter')
    await later()
    await reviewed(515_050, close)
    for (const at of [515_500, 515_540, 517_000]) {
      key('keydown', at, 'Enter', true)
      await later()
      key('keypress', at, 'Enter', true)
      send('click', at, 'money', 0)
      await later()
    }
    expect(sent).toBe(0)

    key('keyup', 517_100, 'Enter')
    await later()
    key('keydown', 517_200, 'Enter')
    await later()
    key('keypress', 517_200, 'Enter')
    send('click', 517_200, 'money', 0)
    expect(sent).toBe(1)
  })

  it('takes Enter that went down on the money button, with its keypress a task later', async () => {
    const close = await waiting(520_000)
    await reviewed(525_050, close)
    key('keydown', 525_100, 'Enter')
    await later()
    key('keypress', 525_101, 'Enter')
    send('click', 525_101, 'money', 0)
    expect(sent).toBe(1)
  })

  it('sends nothing for a key that repeats on the money button and went down before the page noted keys', async () => {
    const close = await waiting(340_000)
    // No Enter is known to be down.
    key('keyup', 340_500, 'Enter')
    await later()
    await reviewed(345_050, close)
    key('keydown', 345_500, 'Enter', true)
    send('click', 345_500, 'money', 0)
    expect(sent).toBe(0)
  })

  it('sends nothing for Space that went down on one amount and comes up on another under the same button', async () => {
    const drawn = await review(400_000, 3_000)
    const money = host.querySelector('button')
    key('keydown', drawn + 2_000, ' ')
    await show({ step: 'review', shown: 'review|25' }, drawn + 2_050)
    frame(drawn + 2_050)
    expect(host.querySelector('button')).toBe(money)
    key('keyup', drawn + 2_600, ' ')
    send('click', drawn + 2_601, 'money', 0)
    expect(sent).toBe(0)

    await later()
    key('keydown', drawn + 3_000, ' ')
    key('keyup', drawn + 3_080, ' ')
    send('click', drawn + 3_080, 'money', 0)
    expect(sent).toBe(1)
  })

  it('takes Space at once when it went down on the money button', async () => {
    const close = await waiting(350_000)
    await reviewed(355_050, close)
    key('keydown', 355_050, ' ')
    key('keyup', 355_130, ' ')
    send('click', 355_130, 'money', 0)
    expect(sent).toBe(1)
  })

  it('sends nothing for Space that went down once the review was in the page, before the frame that draws it', async () => {
    const close = await waiting(380_000)
    await render('review', 385_050)
    expect(host.querySelector('button')).toBe(close)
    key('keydown', 385_100, ' ')
    frame(385_150)
    key('keyup', 385_200, ' ')
    send('click', 385_200, 'money', 0)
    expect(sent).toBe(0)

    await later()
    key('keydown', 385_300, ' ')
    key('keyup', 385_380, ' ')
    send('click', 385_380, 'money', 0)
    expect(sent).toBe(1)
  })

  // The focus was on Close. The busy page has the review and has not drawn
  // it yet.
  it('sends nothing for Enter that goes down on the review before the frame that draws it, also by its repeats', async () => {
    const close = await waiting(530_000)
    await render('review', 535_050)
    expect(host.querySelector('button')).toBe(close)
    key('keydown', 535_100, 'Enter')
    key('keypress', 535_100, 'Enter')
    send('click', 535_100, 'money', 0)
    frame(535_600)
    for (const at of [535_650, 535_683]) {
      key('keydown', at, 'Enter', true)
      key('keypress', at, 'Enter', true)
      send('click', at, 'money', 0)
    }
    expect(sent).toBe(0)

    key('keyup', 535_700, 'Enter')
    await later()
    key('keydown', 535_800, 'Enter')
    key('keypress', 535_800, 'Enter')
    send('click', 535_800, 'money', 0)
    expect(sent).toBe(1)
  })

  it('takes Enter that goes down on the money button while Space from Close is still down, and still holds that Space', async () => {
    const close = await waiting(390_000)
    key('keydown', 395_000, ' ')
    await reviewed(395_050, close)
    await later()
    key('keydown', 395_300, 'Enter')
    send('click', 395_300, 'money', 0)
    expect(sent).toBe(1)
    key('keyup', 395_380, 'Enter')
    await later()
    key('keyup', 395_600, ' ')
    send('click', 395_601, 'money', 0)
    expect(sent).toBe(1)
  })

  it('takes an assistive click at once after a Space press that ended with no click', async () => {
    const close = await waiting(360_000)
    key('keydown', 365_000, ' ')
    await reviewed(365_050, close)
    // Focus had moved: the key comes up and clicks nothing.
    key('keyup', 365_100, ' ')
    await later()
    send('click', 365_101, 'money', 0)
    expect(sent).toBe(1)
  })

  it('takes an assistive click at once while Space that went down on Close is still down', async () => {
    const close = await waiting(370_000)
    key('keydown', 375_000, ' ')
    await reviewed(375_050, close)
    await later()
    send('click', 375_101, 'money', 0)
    expect(sent).toBe(1)

    // The key itself is still held when it comes up.
    key('keyup', 375_600, ' ')
    send('click', 375_601, 'money', 0)
    expect(sent).toBe(1)
  })

  // A Mac browser sends no keyup for a key that comes up while Cmd is
  // down. So after Cmd+Enter anywhere on the page, the page never sees
  // Enter come up.
  const cmdEnter = (at: number) => {
    clock = at
    for (const name of ['Meta', 'Enter'])
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: name,
          metaKey: true,
          bubbles: true,
        })
      )
    document.body.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Meta', bubbles: true })
    )
  }

  it('takes a screen reader’s click long after Cmd+Enter whose Enter came up unseen', async () => {
    const close = await waiting(410_000)
    cmdEnter(411_000)
    await later()
    await reviewed(415_050, close)
    send('click', 435_000, 'money', 0)
    expect(sent).toBe(1)
  })

  it('takes Space pressed anew long after Cmd+Enter whose Enter came up unseen', async () => {
    const close = await waiting(440_000)
    cmdEnter(441_000)
    await later()
    await reviewed(445_050, close)
    key('keydown', 465_000, ' ')
    key('keyup', 465_080, ' ')
    send('click', 465_081, 'money', 0)
    expect(sent).toBe(1)
  })
})

describe('the sheet’s own holds', () => {
  it.each([200, 700, 950])(
    'still hold Cancel for the usual time, with the review %i ms after the press that opened the sheet',
    async (wait) => {
      const drawn = await review(160_000, wait)
      press(drawn + SETTLE_MS - 1, { on: 'cancel' })
      expect(cancelled).toBe(0)
      press(drawn + SETTLE_MS, { on: 'cancel' })
      expect(cancelled).toBe(1)
    }
  )

  it('still hold the whole sheet for the longer time after a wait that offered a way out', async () => {
    pressBefore(170_000)
    await show({ step: 'checking', shown: null }, 170_020)
    await show({ step: 'checking', shown: null, leaving: true }, 190_020)
    await show({ step: 'review', shown: AMOUNT }, 195_000)
    frame(195_000)
    press(195_000 + 700)
    press(195_000 + 700, { on: 'cancel' })
    expect(sent).toBe(0)
    expect(cancelled).toBe(0)
    press(195_000 + SELF_CLOSE_HOLD_MS)
    expect(sent).toBe(1)
  })
})
