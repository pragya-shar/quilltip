// @vitest-environment happy-dom
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  EARLY_TIP_ATTRIBUTE,
  EARLY_TIP_PROPERTY,
  EARLY_TIP_SCRIPT,
  EARLY_TIP_TAKEN_ATTRIBUTE,
  takeEarlyTip,
} from '@/shell/earlyTip'

const win = globalThis as unknown as Record<string, unknown>

beforeAll(() => {
  // As the browser runs it, once, before the dock is parsed.
  new Function(EARLY_TIP_SCRIPT)()
})

let button: HTMLButtonElement
/** What a handler past the document's capture phase (React's) would see. */
let reached: number

beforeEach(() => {
  reached = 0
  document.body.innerHTML = `<div id="root"><div class="qt-read__dock"><button type="button" class="qt-tip__button" ${EARLY_TIP_ATTRIBUTE}="100">Tip Mara $1</button></div></div>`
  button = document.querySelector('button')!
  document.getElementById('root')!.addEventListener('click', () => reached++)
  win[EARLY_TIP_PROPERTY] = null
})
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('a tip pressed before the page scripts run', () => {
  it('is recorded once, with its time, amount and page, and goes no further', () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    button.click()
    expect(win[EARLY_TIP_PROPERTY]).toEqual({
      at: 1_700_000_000_000,
      cents: 100,
      path: location.pathname,
    })
    expect(reached).toBe(0)
    // Pressed from that moment, for the eye and for assistive technology.
    expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
  })

  it('a second press while one is held changes nothing', () => {
    vi.useFakeTimers({ now: 1_000 })
    button.click()
    vi.setSystemTime(2_000)
    button.click()
    expect((win[EARLY_TIP_PROPERTY] as { at: number }).at).toBe(1_000)
    expect(reached).toBe(0)
  })

  it('is not recorded for a button that states no amount', () => {
    button.setAttribute(EARLY_TIP_ATTRIBUTE, '0')
    button.click()
    expect(win[EARLY_TIP_PROPERTY]).toBeNull()
    expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)).toBe(false)
  })

  it('leaves every other click alone, the button once the bar has taken over included', () => {
    const other = document.createElement('button')
    document.getElementById('root')!.append(other)
    other.click()
    button.removeAttribute(EARLY_TIP_ATTRIBUTE)
    button.click()
    expect(reached).toBe(2)
    expect(win[EARLY_TIP_PROPERTY]).toBeNull()
  })

  it('is forgotten when the page is hidden, and when it comes back from the back-forward cache', () => {
    button.click()
    window.dispatchEvent(new Event('pagehide'))
    expect(win[EARLY_TIP_PROPERTY]).toBeNull()
    expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)).toBe(false)
    button.click()
    const restored = new Event('pageshow') as Event & { persisted: boolean }
    Object.defineProperty(restored, 'persisted', { value: true })
    window.dispatchEvent(restored)
    expect(win[EARLY_TIP_PROPERTY]).toBeNull()
    expect(button.getAttribute('aria-busy')).toBeNull()
  })
})

describe('the bar taking it', () => {
  it('gets the record once, and the button is the bar’s from then on', () => {
    vi.useFakeTimers({ now: 5_000 })
    button.click()
    expect(takeEarlyTip()).toEqual({
      at: 5_000,
      cents: 100,
      path: location.pathname,
    })
    expect(takeEarlyTip()).toBeNull()
    expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)).toBe(false)
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(button.hasAttribute(EARLY_TIP_ATTRIBUTE)).toBe(false)
    // A press now reaches the bar's own handler.
    button.click()
    expect(reached).toBe(1)
    expect(win[EARLY_TIP_PROPERTY]).toBeNull()
  })

  it('gets nothing from a record the script did not make, and clears it', () => {
    for (const bad of [
      { at: 1, cents: 100 },
      { at: 1, cents: 1.5, path: '/a/b' },
      { at: -1, cents: 100, path: '/a/b' },
      { at: 1, cents: 100, path: 'https://elsewhere/a' },
      'press',
    ]) {
      win[EARLY_TIP_PROPERTY] = bad
      expect(takeEarlyTip()).toBeNull()
      expect(win[EARLY_TIP_PROPERTY]).toBeNull()
    }
  })
})
