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
  EARLY_TIP_DOWN_PROPERTY,
  EARLY_TIP_LIMIT_MS,
  EARLY_TIP_MAX_CENTS,
  EARLY_TIP_PROPERTY,
  EARLY_TIP_STORE,
  EARLY_TIP_TAKEN_ATTRIBUTE,
  takeEarlyDown,
  takeEarlyTip,
} from '@/shell/earlyTip'
import { OUTBOX_KEY } from '@/lib/payments/storedTips'
import { EARLY_TIP_SCRIPT } from '@/shell/earlyTipScript'
import { FIRST_TIP_RECORD } from '@/shell/earlyTipShared'
import { STARTED_KEY } from '@/shell/firstTip'
import { EARLY_PRESS_LIMIT_MS, tipsStood } from '@/hooks/read/useEarlyPress'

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
  win[EARLY_TIP_DOWN_PROPERTY] = null
})
afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
  document.body.replaceChildren()
})

/** The page becomes hidden (another tab, another app), or visible again. */
const becomes = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

/** The same moment, within what two readings of two clocks may differ. */
const near = (value: number | null | undefined, want: number) => {
  expect(typeof value).toBe('number')
  expect(Math.abs((value as number) - want)).toBeLessThan(5)
}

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
      steady: expect.any(Number),
      cents: 100,
      path: location.pathname,
      stood: '',
      down: '',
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
    // SHA-256 of the 1778-character script. A change to the script sets this
    // anew in the same commit, after those cases have run on the new bytes
    // in Chromium and WebKit (e2e/read.spec.ts, the cases that open the
    // page before its scripts). Nothing else may change one byte of what
    // the page serves.
    expect(EARLY_TIP_SCRIPT).toHaveLength(1778)
    expect(createHash('sha256').update(EARLY_TIP_SCRIPT).digest('hex')).toBe(
      '519b21ecb1eded5108fbe633d209a3b66367cf9b822d08406fb9d103558434e2'
    )
  })

  it('reads the list that the payments code keeps', () => {
    expect(EARLY_TIP_STORE).toBe(OUTBOX_KEY)
  })

  it('reads the record that the first tip’s code keeps', () => {
    expect(FIRST_TIP_RECORD).toBe(STARTED_KEY)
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

  it('is forgotten when the reader goes to another tab or another app: the page becomes hidden and is not left', () => {
    button.click()
    expect(win[EARLY_TIP_PROPERTY]).toMatchObject({ cents: 100 })
    becomes('hidden')
    expect(win[EARLY_TIP_PROPERTY]).toBeNull()
    expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)).toBe(false)
    expect(button.getAttribute('aria-busy')).toBeNull()
    // Back on the page nothing of it is left, and a new press is held.
    becomes('visible')
    expect(win[EARLY_TIP_PROPERTY]).toBeNull()
    expect(takeEarlyTip()).toBeNull()
    button.setAttribute(EARLY_TIP_ATTRIBUTE, '100')
    button.click()
    expect(win[EARLY_TIP_PROPERTY]).toMatchObject({ cents: 100 })
  })

  it('stays when the page only becomes visible', () => {
    button.click()
    becomes('visible')
    expect(win[EARLY_TIP_PROPERTY]).toMatchObject({ cents: 100 })
    expect(button.hasAttribute(EARLY_TIP_TAKEN_ATTRIBUTE)).toBe(true)
  })
})

describe('the bar taking it', () => {
  it('gets the record once, and the button is the bar’s from then on', () => {
    vi.useFakeTimers({ now: T })
    button.click()
    expect(takeEarlyTip()).toEqual({
      at: T,
      made: expect.any(Number),
      steady: expect.any(Number),
      cents: 100,
      path: location.pathname,
      stood: '',
      down: '',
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
    const record = {
      at: now,
      cents: 100,
      path: location.pathname,
      stood: '',
      down: '',
    }
    const taken = (made: unknown) => {
      win[EARLY_TIP_PROPERTY] =
        made === undefined ? record : { ...record, made }
      return takeEarlyTip()
    }
    const at = performance.now()
    expect(taken(at)).toEqual({ ...record, made: at, steady: null })
    expect(taken(0)).toEqual({ ...record, made: 0, steady: null })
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
      expect(taken(bad), String(bad)).toEqual({
        ...record,
        made: null,
        steady: null,
      })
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

// A press has a beginning before its click: the finger or the key goes
// down. A tip of another tab can end in between, and the reader has not
// seen that end. The script keeps the list as it stood at the beginning too.
describe('what stood as the finger or the key of a press went down', () => {
  const BEFORE = '[{"requestId":"tip-1"}]'
  const pointer = (type: string, on: Element = button) =>
    on.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true }))
  const key =
    (type: 'keydown' | 'keyup', on?: Element) =>
    (name: string, more: KeyboardEventInit = {}) =>
      (on ?? button).dispatchEvent(
        new KeyboardEvent(type, { bubbles: true, key: name, ...more })
      )
  const keyDown = key('keydown')
  /** The click of a finger or a mouse: it says that it is one (`detail`), as
   * in a browser. `button.click()` is a click with no pointer: a key's, or
   * a screen reader's. */
  const pointerClick = () =>
    button.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    )
  beforeEach(() => {
    win[EARLY_TIP_DOWN_PROPERTY] = null
    localStorage.setItem(EARLY_TIP_STORE, BEFORE)
  })

  for (const [how, down, click] of [
    ['a finger', () => pointer('pointerdown'), pointerClick],
    ['Space', () => keyDown(' '), () => button.click()],
    ['Enter', () => keyDown('Enter'), () => button.click()],
    [
      'a finger on something inside the button (its icon)',
      () => pointer('pointerdown', button.querySelector('.icon')!),
      pointerClick,
    ],
  ] as const)
    it(`${how}: the record has the list of the beginning and the list of the click, each as it was`, () => {
      down()
      localStorage.removeItem(EARLY_TIP_STORE)
      click()
      expect(takeEarlyTip()).toMatchObject({ down: BEFORE, stood: '' })
      // Used once: a later click with no beginning of its own has its own.
      expect(win[EARLY_TIP_DOWN_PROPERTY]).toBeNull()
    })

  it('a first tip’s record stands on a line of its own after the list, at each end of the press as it was, and as the bar reads it for its own presses', () => {
    const record = '{"id":"press-1","user":"reader-a"}'
    for (const [list, first, text] of [
      [BEFORE, record, `${BEFORE}\n${record}`],
      [null, record, `\n${record}`],
      [BEFORE, null, BEFORE],
      [null, null, ''],
    ] as const) {
      localStorage.clear()
      if (list) localStorage.setItem(EARLY_TIP_STORE, list)
      if (first) localStorage.setItem(FIRST_TIP_RECORD, first)
      expect(tipsStood()).toBe(text)
      button.setAttribute(EARLY_TIP_ATTRIBUTE, '100')
      pointer('pointerdown')
      localStorage.clear()
      pointerClick()
      expect(takeEarlyTip()).toMatchObject({ down: text, stood: '' })
      if (list) localStorage.setItem(EARLY_TIP_STORE, list)
      if (first) localStorage.setItem(FIRST_TIP_RECORD, first)
      button.setAttribute(EARLY_TIP_ATTRIBUTE, '100')
      button.click()
      expect(takeEarlyTip()).toMatchObject({ down: text, stood: text })
    }
  })

  it('a click with no beginning that the script saw has the list of the click for both', () => {
    button.click()
    expect(takeEarlyTip()).toMatchObject({ down: BEFORE, stood: BEFORE })
  })

  it('a beginning on another button is not this click’s', () => {
    const other = document.createElement('button')
    other.setAttribute(EARLY_TIP_ATTRIBUTE, '200')
    button.after(other)
    pointer('pointerdown', other)
    localStorage.removeItem(EARLY_TIP_STORE)
    pointerClick()
    expect(takeEarlyTip()).toMatchObject({ down: '', stood: '' })
  })

  it('a press the browser takes back is no beginning', () => {
    pointer('pointerdown')
    pointer('pointercancel')
    localStorage.removeItem(EARLY_TIP_STORE)
    pointerClick()
    expect(takeEarlyTip()).toMatchObject({ down: '', stood: '' })
  })

  it('a key that repeats, and a key that presses nothing, are no beginning', () => {
    keyDown(' ', { repeat: true })
    keyDown('a')
    keyDown('Tab')
    expect(win[EARLY_TIP_DOWN_PROPERTY]).toBeNull()
  })

  it('a beginning anywhere but on a button the script holds is none', () => {
    pointer('pointerdown', document.getElementById('root')!)
    button.removeAttribute(EARLY_TIP_ATTRIBUTE)
    pointer('pointerdown')
    expect(win[EARLY_TIP_DOWN_PROPERTY]).toBeNull()
  })

  it('the browser refuses the read at the beginning alone: the record says that nobody knows what stood then', () => {
    const read = localStorage.getItem.bind(localStorage)
    let refuses = true
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => {
        if (refuses) throw new DOMException('refused', 'SecurityError')
        return read(key)
      },
    })
    pointer('pointerdown')
    refuses = false
    pointerClick()
    const taken = takeEarlyTip()
    expect(taken?.down).toBeNull()
    expect(taken?.stood).toBe(BEFORE)
  })

  // A press is as old as its beginning. A tip that ends between the finger
  // and its click ended under that press, and the click's time would hide
  // it.
  describe('when it went down', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: T })
      // Well after the page began, so an earlier time is still this page's.
      vi.advanceTimersByTime(5_000)
    })
    /** A beginning whose event carries a time `ago` ms before now. */
    const downAgo = (kind: 'finger' | 'key', ago: number) => {
      const event =
        kind === 'finger'
          ? new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
          : new KeyboardEvent('keydown', { bubbles: true, key: ' ' })
      Object.defineProperty(event, 'timeStamp', {
        value: performance.now() - ago,
      })
      button.dispatchEvent(event)
    }
    const click = (kind: 'finger' | 'key') =>
      kind === 'finger' ? pointerClick() : button.click()

    for (const kind of ['finger', 'key'] as const) {
      it(`a ${kind} goes down and its click comes 800 ms later: the press has the time it went down`, () => {
        const went = Date.now()
        downAgo(kind, 0)
        vi.advanceTimersByTime(800)
        const clicked = performance.now()
        click(kind)
        const taken = takeEarlyTip()
        near(taken?.at, went)
        near(taken?.steady, clicked - 800)
        // Whether it came with the page is still asked of its click. (A
        // pointer's click is no later than the last pointer up.)
        if (kind === 'key') near(taken?.made, clicked)
        else expect(taken?.made).toBeLessThanOrEqual(clicked)
      })

      it(`the page handles a ${kind} 700 ms after it went down: the press has the event's own time, not the handler's`, () => {
        const now = Date.now()
        const steady = performance.now()
        downAgo(kind, 700)
        click(kind)
        const taken = takeEarlyTip()
        near(taken?.at, now - 700)
        near(taken?.steady, steady - 700)
      })

      it(`a ${kind} with an event time ahead of the page's clock: the handler's clock, never a later time`, () => {
        const now = Date.now()
        const steady = performance.now()
        downAgo(kind, -60_000)
        vi.advanceTimersByTime(300)
        click(kind)
        const taken = takeEarlyTip()
        near(taken?.at, now)
        near(taken?.steady, steady)
      })
    }

    // The page's clock stands still while the computer sleeps, and the wall
    // clock does not. A time made from when the page began would lie as far
    // back as the sleep was long, and each press after it would be too old.
    it('the computer slept for an hour: a press after it has the time it went down, not one an hour before, and the page’s clock did not move', () => {
      const steady = performance.now()
      vi.setSystemTime(Date.now() + 3_600_000)
      const went = Date.now()
      downAgo('finger', 0)
      vi.advanceTimersByTime(100)
      pointerClick()
      const taken = takeEarlyTip()
      near(taken?.at, went)
      near(taken?.steady, steady)
      button.setAttribute(EARLY_TIP_ATTRIBUTE, '100')
      downAgo('key', 0)
      const began = takeEarlyDown(button, false)
      near(began?.at, went + 100)
      near(began?.steady, steady + 100)
    })

    // The wall clock can be set back while the page is open. The page's own
    // clock then still says how long ago the finger went down.
    it('the wall clock is set back by two hours while a finger is down: the press keeps both times of its beginning', () => {
      const went = Date.now()
      const steady = performance.now()
      downAgo('finger', 0)
      vi.setSystemTime(went - 7_200_000)
      vi.advanceTimersByTime(100)
      // What the script keeps, before the bar asks whether this page can
      // have given it.
      const kept = win[EARLY_TIP_DOWN_PROPERTY] as unknown[]
      near(kept[3] as number, went)
      near(kept[4] as number, steady)
      pointerClick()
      const record = win[EARLY_TIP_PROPERTY] as { at: number; steady: number }
      near(record.at, went)
      near(record.steady, steady)
    })

    it('a click with no beginning that the script saw is as old as itself, on both clocks', () => {
      vi.advanceTimersByTime(800)
      const clicked = performance.now()
      button.click()
      const taken = takeEarlyTip()
      expect(taken?.at).toBe(Date.now())
      near(taken?.steady, clicked)
      expect(taken?.steady).toBe(taken?.made)
    })

    it('a beginning of the other kind, or on another button, is not this click’s: the click’s own time', () => {
      downAgo('finger', 0)
      vi.advanceTimersByTime(800)
      button.click()
      expect(takeEarlyTip()?.at).toBe(Date.now())
      button.setAttribute(EARLY_TIP_ATTRIBUTE, '100')
      const other = document.createElement('button')
      other.setAttribute(EARLY_TIP_ATTRIBUTE, '200')
      button.after(other)
      pointer('pointerdown', other)
      vi.advanceTimersByTime(800)
      pointerClick()
      expect(takeEarlyTip()?.at).toBe(Date.now())
    })

    it('a second press within the limit of the first one’s beginning changes nothing', () => {
      const went = Date.now()
      downAgo('finger', 0)
      vi.advanceTimersByTime(800)
      pointerClick()
      vi.advanceTimersByTime(EARLY_TIP_LIMIT_MS - 801)
      pointerClick()
      near(takeEarlyTip()?.at, went)
    })
  })

  // A click is not judged by the beginning of another kind of press that
  // came to nothing. A tip can end after such a press, and the later click
  // would be dropped although the reader has long seen that end.
  describe('a beginning whose press came to nothing', () => {
    it('a finger goes down on the button and comes up somewhere else: a later click with no pointer has the list of its own moment', () => {
      pointer('pointerdown')
      pointer('pointerup', document.getElementById('root')!)
      localStorage.removeItem(EARLY_TIP_STORE)
      button.click()
      expect(takeEarlyTip()).toMatchObject({ down: '', stood: '' })
      expect(win[EARLY_TIP_DOWN_PROPERTY]).toBeNull()
    })

    it('Space goes down on the button and no click follows: a later click of a pointer with no beginning that the script saw has the list of its own moment', () => {
      keyDown(' ')
      localStorage.removeItem(EARLY_TIP_STORE)
      pointerClick()
      expect(takeEarlyTip()).toMatchObject({ down: '', stood: '' })
      expect(win[EARLY_TIP_DOWN_PROPERTY]).toBeNull()
    })

    // Nothing ends a beginning by time: a click that the page handles late
    // still finds it.
    it('a finger’s click that comes long after the finger came up still has the beginning', () => {
      vi.useFakeTimers({ now: T })
      pointer('pointerdown')
      pointer('pointerup')
      localStorage.removeItem(EARLY_TIP_STORE)
      vi.advanceTimersByTime(2_500)
      pointerClick()
      expect(takeEarlyTip()).toMatchObject({ down: BEFORE, stood: '' })
    })

    it('Space comes up on the button and its click follows: the click has the beginning', () => {
      keyDown(' ')
      localStorage.removeItem(EARLY_TIP_STORE)
      key('keyup')(' ')
      button.click()
      expect(takeEarlyTip()).toMatchObject({ down: BEFORE, stood: '' })
    })
  })

  describe('for a click that the bar handles itself', () => {
    it('the bar takes the list of the beginning once, for the button it began on', () => {
      keyDown(' ')
      localStorage.removeItem(EARLY_TIP_STORE)
      expect(takeEarlyDown(button, false)?.stood).toBe(BEFORE)
      expect(takeEarlyDown(button, false)).toBeUndefined()
    })

    it('nothing stored at the beginning is an empty list, not an unknown one', () => {
      localStorage.removeItem(EARLY_TIP_STORE)
      pointer('pointerdown')
      expect(takeEarlyDown(button, true)?.stood).toBe('')
    })

    it('a refused read at the beginning is unknown: null', () => {
      vi.stubGlobal('localStorage', {
        getItem: () => {
          throw new DOMException('refused', 'SecurityError')
        },
      })
      pointer('pointerdown')
      const taken = takeEarlyDown(button, true)
      expect(taken).toBeDefined()
      expect(taken?.stood).toBeNull()
    })

    it('a finger’s beginning is not taken for a click with no pointer, nor a key’s for a pointer’s click: undefined, and it is cleared', () => {
      pointer('pointerdown')
      expect(takeEarlyDown(button, false)).toBeUndefined()
      expect(win[EARLY_TIP_DOWN_PROPERTY]).toBeNull()
      keyDown(' ')
      expect(takeEarlyDown(button, true)).toBeUndefined()
      expect(win[EARLY_TIP_DOWN_PROPERTY]).toBeNull()
    })

    it('the bar gets when it went down, on the wall clock and on the page’s own', () => {
      vi.useFakeTimers({ now: T })
      vi.advanceTimersByTime(5_000)
      const steady = performance.now()
      pointer('pointerdown')
      vi.advanceTimersByTime(800)
      const began = takeEarlyDown(button, true)
      near(began?.at, T + 5_000)
      near(began?.steady, steady)
    })

    it('a time that this page cannot have given is none: the bar counts the press from its click', () => {
      for (const bad of [
        undefined,
        null,
        '12',
        Number.NaN,
        Number.POSITIVE_INFINITY,
        -1,
        Date.now() + 60_000,
        Math.floor(performance.timeOrigin) - 1,
      ]) {
        win[EARLY_TIP_DOWN_PROPERTY] = [button, BEFORE, true, bad]
        expect(takeEarlyDown(button, true), String(bad)).toEqual({
          stood: BEFORE,
          at: null,
          steady: null,
        })
      }
      const wall = Date.now()
      for (const bad of [
        undefined,
        null,
        '12',
        Number.NaN,
        Number.POSITIVE_INFINITY,
        -1,
        performance.now() + 60_000,
      ]) {
        win[EARLY_TIP_DOWN_PROPERTY] = [button, BEFORE, true, wall, bad]
        expect(takeEarlyDown(button, true), String(bad)).toEqual({
          stood: BEFORE,
          at: wall,
          steady: null,
        })
      }
    })

    it('no beginning, one on another button, or anything the script did not make: undefined, and it is cleared', () => {
      expect(takeEarlyDown(button, true)).toBeUndefined()
      pointer('pointerdown')
      expect(
        takeEarlyDown(document.createElement('button'), true)
      ).toBeUndefined()
      expect(win[EARLY_TIP_DOWN_PROPERTY]).toBeNull()
      pointer('pointerdown')
      expect(takeEarlyDown(null, true)).toBeUndefined()
      for (const bad of [7, 'x', {}, [], [button], [button, 'x']]) {
        win[EARLY_TIP_DOWN_PROPERTY] = bad
        for (const kind of [true, false]) {
          expect(
            takeEarlyDown(button, kind),
            JSON.stringify(bad)
          ).toBeUndefined()
        }
        expect(win[EARLY_TIP_DOWN_PROPERTY]).toBeNull()
      }
    })
  })
})
