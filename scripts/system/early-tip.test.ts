// @vitest-environment happy-dom
import { createHash } from 'node:crypto'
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
  EARLY_TIP_LIMIT_MS,
  EARLY_TIP_MAX_CENTS,
  EARLY_TIP_PROPERTY,
  EARLY_TIP_STORE,
  EARLY_TIP_TAKEN_ATTRIBUTE,
  takeEarlyTip,
} from '@/shell/earlyTip'
import { OUTBOX_KEY } from '@/lib/payments/storedTips'
import { EARLY_TIP_SCRIPT } from '@/shell/earlyTipScript'
import { EARLY_PRESS_LIMIT_MS } from '@/hooks/read/useEarlyPress'

const win = globalThis as unknown as Record<string, unknown>

beforeAll(() => {
  // As the browser runs it, once, before the dock is parsed.
  new Function(EARLY_TIP_SCRIPT)()
})

let button: HTMLButtonElement
/** What a handler past the document's capture phase (React's) would see. */
let reached: number
/** Now, in this document: a fake clock starts here, after the page began. */
let T: number

beforeEach(() => {
  reached = 0
  T = Date.now()
  document.body.innerHTML = `<div id="root"><div class="qt-read__dock"><button type="button" class="qt-tip__button" ${EARLY_TIP_ATTRIBUTE}="100"><span class="icon"></span>Tip Mara $1</button></div></div>`
  button = document.querySelector('button')!
  document.getElementById('root')!.addEventListener('click', () => reached++)
  win[EARLY_TIP_PROPERTY] = null
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
  document.body.replaceChildren()
})

const restoredFromCache = () => {
  const restored = new Event('pageshow') as Event & { persisted: boolean }
  Object.defineProperty(restored, 'persisted', { value: true })
  window.dispatchEvent(restored)
}

describe('a tip pressed before the page scripts run', () => {
  it('is recorded once, with its time, amount and page, and goes no further', () => {
    vi.useFakeTimers({ now: T })
    button.click()
    expect(win[EARLY_TIP_PROPERTY]).toEqual({
      at: T,
      made: expect.any(Number),
      cents: 100,
      path: location.pathname,
      stood: '',
    })
    expect(reached).toBe(0)
    // Pressed from that moment, for the eye and for assistive technology.
    expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
  })

  /** A press whose event carries this time; `detail` above 0 for a
   * pointer's click, 0 for the keyboard's. */
  const pressAt = (timeStamp: number, detail = 0) => {
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail,
    })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    button.dispatchEvent(event)
    return (win[EARLY_TIP_PROPERTY] as { made: number }).made
  }

  /** A pointer goes up, anywhere on the page, at this time. */
  const pointerUpAt = (timeStamp: number) => {
    const event = new Event('pointerup', { bubbles: true })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    button.dispatchEvent(event)
  }

  it('is recorded on the page’s own clock: the time of the event', () => {
    const at = performance.now() - 5
    expect(pressAt(at)).toBe(at)
  })

  // Before any pointer has gone up in this file: the script keeps the last
  // one for the page's life, so this case stands before the next ones.
  it('a pointer’s click with no pointer up before it keeps its own time', () => {
    const at = performance.now() - 5
    expect(pressAt(at, 1)).toBe(at)
  })

  it('a pointer’s click the page handled late (an engine that stamps a click when it is handled) has the time the pointer went up', () => {
    const now = performance.now()
    const up = now / 2
    pointerUpAt(up)
    expect(pressAt(now, 1)).toBe(up)
  })

  it('a pointer’s click stamped before the last pointer up keeps its own, earlier time', () => {
    const now = performance.now()
    pointerUpAt(now)
    expect(pressAt(now / 2, 1)).toBe(now / 2)
  })

  it('a keyboard’s click after an old pointer up keeps its own time', () => {
    const now = performance.now()
    pointerUpAt(now / 4)
    expect(pressAt(now, 0)).toBe(now)
  })

  it('with an event time later than the page’s clock (an engine that counts it otherwise): the clock’s own time, never a later one', () => {
    const before = performance.now()
    const made = pressAt(before + 60_000)
    expect(made).toBeGreaterThanOrEqual(before)
    expect(made).toBeLessThanOrEqual(performance.now())
  })

  it('with an event time of 0: recorded as made when the page began, so it came with the page', () => {
    expect(pressAt(0)).toBe(0)
  })

  it('keeps what stood in the list of unanswered tips as it was made, whatever happens to the list after', () => {
    const list = '[{"requestId":"tip-1"}]'
    localStorage.setItem(EARLY_TIP_STORE, list)
    button.click()
    localStorage.removeItem(EARLY_TIP_STORE)
    expect(takeEarlyTip()?.stood).toBe(list)
    // Nothing is written for it.
    expect(localStorage).toHaveLength(0)
  })

  it('is recorded all the same when the browser refuses the read, and then says that nobody knows', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('refused', 'SecurityError')
      },
    })
    button.click()
    expect(win[EARLY_TIP_PROPERTY]).toMatchObject({ cents: 100 })
    expect(reached).toBe(0)
    expect(takeEarlyTip()?.stood).toBeNull()
  })

  it('is held when the press lands on something inside the button (its icon)', () => {
    document.querySelector<HTMLElement>('.icon')!.click()
    expect((win[EARLY_TIP_PROPERTY] as { cents: number }).cents).toBe(100)
    expect(reached).toBe(0)
  })

  it('a second press while one is held changes nothing and goes no further', () => {
    vi.useFakeTimers({ now: T })
    button.click()
    vi.setSystemTime(T + 1_000)
    button.click()
    expect((win[EARLY_TIP_PROPERTY] as { at: number }).at).toBe(T)
    expect(reached).toBe(0)
  })

  it('gives the button back after the limit when the bar never takes it, and keeps the record for a late bar', () => {
    vi.useFakeTimers({ now: T })
    button.click()
    vi.advanceTimersByTime(EARLY_TIP_LIMIT_MS - 1)
    expect(button.getAttribute('aria-busy')).toBe('true')
    vi.advanceTimersByTime(1)
    expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)).toBe(false)
    expect(button.getAttribute('aria-busy')).toBeNull()
    // Kept: a bar that mounts now finds it past the limit and says so.
    expect((win[EARLY_TIP_PROPERTY] as { at: number }).at).toBe(T)
    // A new press replaces the stale record.
    button.click()
    expect((win[EARLY_TIP_PROPERTY] as { at: number }).at).toBe(
      T + EARLY_TIP_LIMIT_MS
    )
    expect(button.getAttribute('aria-busy')).toBe('true')
  })

  it('at the limit gives back only its own press, never a newer one', () => {
    vi.useFakeTimers({ now: T })
    button.click()
    // That press is forgotten (back-forward cache), and a new one is made.
    vi.advanceTimersByTime(1_000)
    restoredFromCache()
    button.click()
    // The first press's limit passes: the newer press keeps its look.
    vi.advanceTimersByTime(EARLY_TIP_LIMIT_MS - 1_000)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)).toBe(true)
    vi.advanceTimersByTime(1_000)
    expect(button.getAttribute('aria-busy')).toBeNull()
  })

  it('is not held on a button marked unavailable, and the click goes on', () => {
    button.setAttribute('aria-disabled', 'true')
    button.click()
    expect(win[EARLY_TIP_PROPERTY]).toBeNull()
    expect(reached).toBe(1)
  })

  it('is not held, and the click goes on, when the button states no amount it can send', () => {
    for (const value of [
      '0',
      '',
      'abc',
      '-5',
      '0x10',
      '1e9',
      '100.7',
      ' 100',
      String(EARLY_TIP_MAX_CENTS + 1),
    ]) {
      reached = 0
      button.setAttribute(EARLY_TIP_ATTRIBUTE, value)
      button.click()
      expect(win[EARLY_TIP_PROPERTY], value).toBeNull()
      expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE), value).toBe(false)
      expect(reached, value).toBe(1)
    }
  })

  it('is served byte for byte as the script the browser cases of a press before the page scripts ran with', () => {
    // SHA-256 of the 1087-character script. A change to the script sets this
    // anew in the same commit, after those cases have run on the new bytes
    // in Chromium and WebKit (e2e/read.spec.ts, the cases that open the
    // page before its scripts). Nothing else may change one byte of what
    // the page serves.
    expect(EARLY_TIP_SCRIPT).toHaveLength(1087)
    expect(createHash('sha256').update(EARLY_TIP_SCRIPT).digest('hex')).toBe(
      '0cf0c1e6c8d41529e638e03ad6b5037165017f878c0c23c1519f38a32ad3a708'
    )
  })

  it('reads the list that the payments code keeps', () => {
    expect(EARLY_TIP_STORE).toBe(OUTBOX_KEY)
  })

  it('has the tip bar’s early-press limit', () => {
    expect(EARLY_TIP_LIMIT_MS).toBe(EARLY_PRESS_LIMIT_MS)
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
    restoredFromCache()
    expect(win[EARLY_TIP_PROPERTY]).toBeNull()
    expect(button.getAttribute('aria-busy')).toBeNull()
  })
})

describe('the bar taking it', () => {
  it('gets the record once, and the button is the bar’s from then on', () => {
    vi.useFakeTimers({ now: T })
    button.click()
    expect(takeEarlyTip()).toEqual({
      at: T,
      made: expect.any(Number),
      cents: 100,
      path: location.pathname,
      stood: '',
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

  it('gets the press’s time on the page’s clock only when this page’s clock could have given it', () => {
    const now = Date.now()
    const record = { at: now, cents: 100, path: location.pathname, stood: '' }
    const taken = (made: unknown) => {
      win[EARLY_TIP_PROPERTY] =
        made === undefined ? record : { ...record, made }
      return takeEarlyTip()
    }
    const at = performance.now()
    expect(taken(at)).toEqual({ ...record, made: at })
    expect(taken(0)).toEqual({ ...record, made: 0 })
    // No time, not a number, below zero, or ahead of the clock: the record
    // is given with none, and the bar sends nothing for it.
    for (const bad of [
      undefined,
      null,
      '12',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -1,
      performance.now() + 60_000,
    ])
      expect(taken(bad), String(bad)).toEqual({ ...record, made: null })
  })

  it('gets a record without the list, or with anything but its text, as one that nobody knows', () => {
    const record = { at: Date.now(), cents: 100, path: location.pathname }
    for (const stood of [undefined, null, 7, [], {}]) {
      win[EARLY_TIP_PROPERTY] = { ...record, stood }
      expect(takeEarlyTip()?.stood, String(stood)).toBeNull()
    }
  })

  it('gets nothing from a record the script did not make, and clears it', () => {
    const now = Date.now()
    const path = location.pathname
    for (const bad of [
      { at: now, cents: 100 },
      { at: now, cents: 1.5, path },
      { at: now, cents: 0, path },
      { at: now, cents: EARLY_TIP_MAX_CENTS + 1, path },
      { at: now, cents: 1e12, path },
      { at: now, cents: Number.MAX_SAFE_INTEGER + 2, path },
      // A time in the future, or before this page began.
      { at: now + 60_000, cents: 100, path },
      { at: Math.floor(performance.timeOrigin) - 1, cents: 100, path },
      { at: -1, cents: 100, path },
      // Not exactly a pathname of this origin.
      { at: now, cents: 100, path: `${path}?x=1` },
      { at: now, cents: 100, path: `${path}#h` },
      { at: now, cents: 100, path: '//evil.test/a' },
      { at: now, cents: 100, path: 'https://elsewhere/a' },
      { at: now, cents: 100, path: 'a/b' },
      'press',
    ]) {
      win[EARLY_TIP_PROPERTY] = bad
      expect(takeEarlyTip(), JSON.stringify(bad)).toBeNull()
      expect(win[EARLY_TIP_PROPERTY]).toBeNull()
    }
  })
})
