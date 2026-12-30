// @vitest-environment happy-dom
/**
 * Turn off quick tips, opened as the first sheet of a page load. Its button
 * stops the device's approvals on the press, with no later question, so the
 * second tap of the double tap that opened the sheet must not reach it. The
 * sheet's code arrives after that press: the shell noted it
 * (`system/pressGuard`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, button, log, open, reader, until, type Sheet } from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const CONFIRM = 'Turn off quick tips'
/** The hold of a sheet that opens on the heels of a press (`SETTLE_MS`). */
const HOLD_MS = 400

/** The page's clock, as the guard reads it. */
let clock = 0

const send = (target: EventTarget, type: string, detail = 0) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    detail,
  })
  Object.defineProperty(event, 'timeStamp', { value: clock })
  target.dispatchEvent(event)
}

/** A finger's tap, as the page gets it: down, up, click. */
const tap = (target: EventTarget) =>
  act(async () => {
    send(target, 'pointerdown')
    send(target, 'pointerup')
    send(target, 'click', 1)
  })

/** Enter on a button: a click with no pointer. */
const key = (target: HTMLElement) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
    send(target, 'click')
  })

/** The sheet for this device's key, opened by a tap at `at`: the shell is on
 * the page, the tap is made, and only then does the sheet's code arrive. */
const openedByATapAt = (at: number): Sheet => ({
  name: 'turn off quick tips',
  search: 'connected&device=ready&other-key',
  confirm: CONFIRM,
  known: 'paid by your wallet',
  ends: true,
  async element(services, close) {
    await import('@/system/pressGuard')
    clock = at
    send(document.body, 'pointerdown')
    send(document.body, 'pointerup')
    const { createElement } = await import('react')
    const { TurnOffFlow } =
      await import('@/components/pocket/money/TurnOffFlow')
    return createElement(TurnOffFlow, {
      services,
      keyId: 0,
      device: 'this',
      close,
    })
  },
})

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('turn off quick tips, the first sheet of a page load', () => {
  it('the second tap of the double tap that opened it stops nothing, and a tap after the hold turns quick tips off', async () => {
    await open(openedByATapAt(10_000))
    const { address } = await reader()
    clock = 10_150
    await tap(button(CONFIRM)!)
    expect(log.stopped).toEqual([])
    expect(button(CONFIRM)).toBeDefined()
    // A slow second press, meant: after the hold.
    clock = 10_000 + HOLD_MS + 1
    await tap(button(CONFIRM)!)
    await until(() => expect(log.stopped[0]).toEqual([0, address]))
  })

  it('a key press on its button turns quick tips off at once', async () => {
    await open(openedByATapAt(20_000))
    const { address } = await reader()
    clock = 20_050
    await key(button(CONFIRM)!)
    await until(() => expect(log.stopped[0]).toEqual([0, address]))
  })
})
