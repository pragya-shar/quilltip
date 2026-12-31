// @vitest-environment happy-dom
/**
 * A sheet belongs to the account that is signed in while it is open
 * (shell/sheets/sheetOwner.ts). While the page asks again whether that sign-in
 * still stands, nothing of the sheet's body is in the document, and it comes
 * back as it was. When the account is gone, the sheet closes, with nothing of
 * it in the closing sheet either.
 */
import {
  act,
  createElement as h,
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createPortal, flushSync } from 'react-dom'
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
  AuthSessionContext,
  PrivateView,
  VisiblePair,
  type Visibility,
} from '@/lib/auth/privateView'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { resetPresses } from '@/system/pressGuard'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('convex/react', () => ({}))

const SECRET = 'Leave It Overnight'
const LINK = 'https://example.com/record/of-this-tip'
const LONG = 'A sheet that is longer than the screen. '.repeat(40)

let runs: string[] = []
let sent = 0
let under = 0
let left = 0
let atMount: boolean[] = []

/** A body with a step of its own, typed words, a link, a button that sends and
 * one that only leaves. */
function PrivateBody({ props, open }: SheetBodyProps<{ name?: string }>) {
  const [step, setStep] = useState(1)
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    atMount.push(root.current!.isConnected)
  }, [])
  useEffect(() => {
    runs.push('starts')
    return () => void runs.push('ends')
  }, [])
  useEffect(() => void runs.push(open ? 'open' : 'closing'), [open])
  return h(
    'div',
    { ref: root },
    h('p', null, `${props?.name ?? SECRET}, step ${step}`),
    h('a', { href: LINK }, 'Public record'),
    h('p', null, LONG),
    h('input', { 'aria-label': 'Note' }),
    h('button', { type: 'button', onClick: () => setStep((n) => n + 1) }, 'On'),
    h('button', { type: 'button', id: 'send', onClick: () => sent++ }, 'Send'),
    h(
      'button',
      { type: 'button', 'data-leaves': '', onClick: () => left++ },
      h('span', null, 'Not now')
    )
  )
}

/** A body whose action stands in the sheet's footer, outside the body. */
const FooterBody = ({ footer }: SheetBodyProps<unknown>) =>
  footer
    ? createPortal(
        h(
          Fragment,
          null,
          h('button', { id: 'pay', onClick: () => sent++ }, `Pay ${SECRET}`),
          h('button', { 'data-leaves': '', onClick: () => left++ }, 'Not now')
        ),
        footer
      )
    : null

type Stand = {
  view: Visibility
  pair?: string | null
  confirming?: boolean
}
const HERE: Stand = { view: 'current', pair: 'reader-a|1' }
const CHECKED: Stand = { view: 'checking', pair: 'reader-a|1' }
const OUT: Stand = { view: 'signed-out', pair: null }

let root: Root
let SheetLayer: typeof import('@/shell/SheetLayer').SheetLayer
let sheetStack: typeof import('@/shell/sheetStack').sheetStack
let useSheets: typeof import('@/shell/useSheets').useSheets
let declarations: typeof import('@/shell/sheets').SHEET_DECLARATIONS
let registerSheet: typeof import('@/shell/sheetRegistry').registerSheet
let preloadSheet: typeof import('@/shell/sheets/loadSheet').preloadSheet
let belongsToAccount: typeof import('@/shell/sheets/sheetOwner').belongsToAccount

beforeAll(async () => {
  ;({ SheetLayer } = await import('@/shell/SheetLayer'))
  ;({ sheetStack } = await import('@/shell/sheetStack'))
  ;({ useSheets } = await import('@/shell/useSheets'))
  ;({ SHEET_DECLARATIONS: declarations } = await import('@/shell/sheets'))
  ;({ registerSheet } = await import('@/shell/sheetRegistry'))
  ;({ preloadSheet } = await import('@/shell/sheets/loadSheet'))
  ;({ belongsToAccount } = await import('@/shell/sheets/sheetOwner'))
  declarations['own-sheet'] = {
    title: (props: { name?: string } | null) =>
      props ? `Tip to ${props.name ?? SECRET}` : 'A tip',
    load: async () => ({ default: PrivateBody as never }),
  }
  await preloadSheet('own-sheet')
  declarations['own-footer'] = {
    title: 'A tip',
    footer: true,
    load: async () => ({ default: FooterBody as never }),
  }
  await preloadSheet('own-footer')
}, 60_000)

/** For each commit, whether the sheet still stood open as it ended: before the
 * browser drew it. */
let openAtCommits: boolean[] = []
function Page() {
  useLayoutEffect(() => {
    openAtCommits.push(sheetStack.isOpen('own-sheet'))
  })
  return h(
    Fragment,
    null,
    h('button', { type: 'button', id: 'under', onClick: () => under++ }, 'Tip'),
    h(SheetLayer, { entries: useSheets(), wide: false })
  )
}
const draw = (next: Stand) => {
  root.render(
    h(
      AuthSessionContext.Provider,
      {
        value: {
          signOutFrom: null,
          awaitingConfirmation: next.confirming ?? false,
          beginSignOut: () => {},
          failSignOut: () => {},
        },
      },
      h(
        VisiblePair.Provider,
        { value: next.pair },
        h(PrivateView.Provider, { value: next.view }, h(Page))
      )
    )
  )
}
const become = (next: Stand) => act(async () => draw(next))
/** One commit, and nothing after it: what the browser would draw. */
const inOneCommit = (next: Stand) => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  env.IS_REACT_ACT_ENVIRONMENT = false
  flushSync(() => draw(next))
  env.IS_REACT_ACT_ENVIRONMENT = true
}
const open = (id = 'own-sheet', props: unknown = {}) =>
  act(async () => void sheetStack.open(id, props))
const wait = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

/** The whole document, attributes and typed words included. */
const document_ = () =>
  document.documentElement.outerHTML +
  [...document.querySelectorAll('input')].map((field) => field.value).join()
const dialog = () => document.querySelector('dialog')
const title = () => document.querySelector<HTMLElement>('[data-modal-title]')
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (el) => el.textContent === name || el.getAttribute('aria-label') === name
  )
const expectNothing = () => {
  expect(document_()).not.toContain(SECRET)
  expect(document_()).not.toContain(LINK)
  expect(document_()).not.toContain('Typed')
  expect(document_()).not.toContain('Tip to')
}

const pointer = (type: string, on: Element) =>
  on.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerType: 'touch',
    })
  )
const click = (on: Element, detail = 1) =>
  on.dispatchEvent(
    new MouseEvent('click', { bubbles: true, cancelable: true, detail })
  )
const key = (type: string, on: Element, repeat = false, name = 'Enter') =>
  on.dispatchEvent(
    new KeyboardEvent(type, {
      bubbles: true,
      cancelable: true,
      key: name,
      repeat,
    })
  )
const tap = (on: Element) => {
  pointer('pointerdown', on)
  pointer('pointerup', on)
  click(on)
}
/** By finger, by key, by an assistive press with neither. */
const PRESSES: [string, (on: Element) => void][] = [
  ['a tap', tap],
  [
    'Enter',
    (on) => {
      key('keydown', on)
      click(on, 0)
      key('keyup', on)
    },
  ],
  ['an assistive press', (on) => click(on, 0)],
]
/** The window loses the focus: whatever comes up now is not heard here. */
const leaveWindow = () => window.dispatchEvent(new FocusEvent('blur'))

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'],
  })
  vi.advanceTimersByTime(10_000)
  resetPresses()
  runs = []
  sent = 0
  under = 0
  left = 0
  atMount = []
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => sheetStack.closeAll())
  await wait(1_000)
  await act(async () => root.unmount())
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('while the sign-in is checked', () => {
  it('nothing of the sheet is in the document from that very commit, its title and name included', async () => {
    await become(HERE)
    await open()
    const field = document.querySelector('input')!
    field.value = 'Typed'
    expect(document_()).toContain(SECRET)
    expect(title()!.textContent).toBe(`Tip to ${SECRET}`)

    inOneCommit(CHECKED)
    expectNothing()
    expect(dialog()!.open).toBe(true)
    expect(title()!.textContent).toBe('A tip')
    expect(dialog()!.getAttribute('aria-labelledby')).toBe(title()!.id)
  })

  it('an action in the footer leaves with the body, and comes back', async () => {
    await become(HERE)
    await open('own-footer')
    expect(document_()).toContain(`Pay ${SECRET}`)
    inOneCommit(CHECKED)
    expectNothing()
    await become(HERE)
    expect(document_()).toContain(`Pay ${SECRET}`)
    inOneCommit(OUT)
    expectNothing()
  })

  it('the same reader finds the sheet as it was: its step, the typed words, the place', async () => {
    await become(HERE)
    await open()
    await act(async () => button('On')!.click())
    const field = document.querySelector('input')!
    field.value = 'Typed'
    const scroller = document.querySelector('.qt-modal__body')!
    scroller.scrollTop = 120

    await become(CHECKED)
    scroller.scrollTop = 0
    await wait(30_000)
    await become(HERE)
    expect(document_()).toContain(`${SECRET}, step 2`)
    expect(document.querySelector('input')).toBe(field)
    expect(field.value).toBe('Typed')
    expect(scroller.scrollTop).toBe(120)
    expect(title()!.textContent).toBe(`Tip to ${SECRET}`)
    // It never stopped: what it waits for is still its own.
    expect(runs).toEqual(['starts', 'open'])
  })

  it('it says why only when the check takes long', async () => {
    await become(HERE)
    await open()
    await become(CHECKED)
    await wait(999)
    expect(dialog()!.textContent).not.toContain('Checking')
    await wait(1)
    expect(dialog()!.querySelector('[role="status"]')!.textContent).toBe(
      'Checking your sign-in.'
    )
    await become(HERE)
    expect(dialog()!.textContent).not.toContain('Checking')
  })

  it('the focus goes from what left to the title, and stays there', async () => {
    await become(HERE)
    await open()
    button('Send')!.focus()
    await become(CHECKED)
    expect(document.activeElement).toBe(title())
    await become(HERE)
    expect(document.activeElement).toBe(title())
  })

  it('the focus of an action in the footer goes to the title too', async () => {
    await become(HERE)
    await open('own-footer')
    document.querySelector<HTMLElement>('#pay')!.focus()
    await become(CHECKED)
    expect(document.activeElement).toBe(title())
    await become(HERE)
    expect(document.activeElement).toBe(title())
  })

  it('focus outside the body stays where it is', async () => {
    await become(HERE)
    await open()
    button('Close')!.focus()
    await become(CHECKED)
    expect(document.activeElement).toBe(button('Close'))
  })

  it('Close works, and nothing comes back', async () => {
    await become(HERE)
    await open()
    await become(CHECKED)
    await act(async () => button('Close')!.click())
    await become(HERE)
    await wait(300)
    expect(sheetStack.get()).toEqual([])
    expect(runs).toEqual(['starts', 'open', 'closing', 'ends'])
  })

  it('a sheet opened meanwhile draws its body only when the reader is known', async () => {
    await become(CHECKED)
    await open()
    expect(dialog()!.open).toBe(true)
    expect(runs).toEqual([])
    expectNothing()
    await become(HERE)
    expect(document_()).toContain(SECRET)
    expect(runs).toEqual(['starts', 'open'])
  })
})

describe('the first drawing of a body', () => {
  it('finds itself in the document, as its own effects expect', async () => {
    await become(HERE)
    await open()
    expect(atMount).toEqual([true])
  })

  it('also after a check', async () => {
    await become(CHECKED)
    await open()
    await become(HERE)
    expect(atMount).toEqual([true])
  })
})

describe('when the account is gone', () => {
  const ends: [string, Stand[]][] = [
    ['a sign-out', [OUT]],
    ['a check that ends signed out', [CHECKED, OUT]],
    [
      'the session of another account',
      [{ view: 'current', pair: 'reader-b|2' }],
    ],
    [
      'the session of another account, checked first',
      [
        { view: 'checking', pair: 'reader-b|2' },
        { view: 'current', pair: 'reader-b|2' },
      ],
    ],
  ]
  it.each(ends)(
    '%s closes the sheet, with nothing of it in the closing sheet',
    async (_, steps) => {
      await become(HERE)
      await open()
      document.querySelector('input')!.value = 'Typed'
      for (const step of steps) {
        openAtCommits = []
        inOneCommit(step)
        expectNothing()
      }
      expect(openAtCommits[0]).toBe(false)
      await act(async () => {})
      expect(sheetStack.isOpen('own-sheet')).toBe(false)
      expectNothing()
      // The exit is drawn for 220 ms.
      await wait(110)
      expect(dialog()).not.toBeNull()
      expectNothing()
      await wait(110)
      expect(dialog()).toBeNull()
      // As by the reader's own Close: its end is told once.
      expect(runs).toEqual(['starts', 'open', 'closing', 'ends'])
    }
  )

  /** By finger, by key, by an assistive press with neither. */
  const PRESSES: [string, (on: Element) => void][] = [
    [
      'a tap',
      (on) => {
        pointer('pointerdown', on)
        pointer('pointerup', on)
        click(on)
      },
    ],
    [
      'Enter',
      (on) => {
        key('keydown', on)
        click(on, 0)
        key('keyup', on)
      },
    ],
    ['an assistive press', (on) => click(on, 0)],
  ]
  const NEXT: [string, Stand][] = [
    ['nobody', OUT],
    ['another account', { view: 'current', pair: 'reader-b|2' }],
  ]
  it.each(
    PRESSES.flatMap(([name, press]) =>
      NEXT.map(([who, next]) => ({ name, press, who, next }))
    )
  )(
    '$name meant for it does nothing on the page of $who for a second',
    async ({ press, next }) => {
      const page = () => document.querySelector('#under')!
      for (const at of [0, 399, 400, 999]) {
        await become(HERE)
        await open()
        await wait(2_000)
        await become(next)
        await wait(at)
        press(page())
        expect(under, `${at} ms`).toBe(0)
        await wait(2_000)
      }
      await become(HERE)
      await open()
      await wait(2_000)
      await become(next)
      await wait(1_000)
      press(page())
      expect(under).toBe(1)
    }
  )

  it('a sheet that opens after it takes presses at once', async () => {
    await become(HERE)
    await open()
    await wait(2_000)
    await become({ view: 'current', pair: 'reader-b|2' })
    await wait(300)
    await open()
    const send = document.querySelector('#send')!
    key('keydown', send)
    click(send, 0)
    key('keyup', send)
    expect(sent).toBe(1)
  })

  it('a sheet asked for with nobody here holds no press', async () => {
    await become(OUT)
    await open()
    click(document.querySelector('#under')!, 0)
    expect(under).toBe(1)
  })

  it('the reader who comes back while the sheet leaves does not bring it back', async () => {
    await become(HERE)
    await open()
    await become(OUT)
    await wait(100)
    await become(HERE)
    expectNothing()
    await wait(200)
    expect(dialog()).toBeNull()
  })

  it('the next account opens a sheet of its own', async () => {
    await become(HERE)
    await open()
    await become(OUT)
    await wait(300)
    await become({ view: 'current', pair: 'reader-b|2' })
    await open('own-sheet', { name: 'Another article' })
    expect(document_()).toContain('Another article')
    expect(document_()).not.toContain(SECRET)
  })

  it('a sheet asked for with nobody here is not drawn', async () => {
    await become(OUT)
    await open()
    expectNothing()
    await wait(300)
    expect(sheetStack.get()).toEqual([])
    expect(runs).toEqual([])
  })
})

describe('the same account goes on', () => {
  it('a new session of it changes nothing, and no press is refused', async () => {
    await become(HERE)
    await open()
    await wait(1_000)
    await become({ view: 'current', pair: 'reader-a|2' })
    expect(document_()).toContain(SECRET)
    expect(document_()).not.toContain('Checking')
    await act(async () => button('Send')!.click())
    expect(sent).toBe(1)
    expect(runs).toEqual(['starts', 'open'])
  })

  it('a sign-in that waits for the server is no sign-out', async () => {
    await become({ view: 'signed-out', pair: 'reader-a|1', confirming: true })
    await open()
    expect(dialog()!.open).toBe(true)
    expectNothing()
    await become(HERE)
    expect(document_()).toContain(SECRET)
  })

  it('one that the server never answers ends as a sign-out', async () => {
    await become({ view: 'signed-out', pair: 'reader-a|1', confirming: true })
    await open()
    await become({ view: 'signed-out', pair: 'reader-a|1' })
    await wait(300)
    expect(sheetStack.get()).toEqual([])
  })
})

describe('a press as the sheet comes back', () => {
  const back = async () => {
    await become(HERE)
    await open()
    await wait(1_000)
    await become(CHECKED)
    await wait(500)
    await become(HERE)
  }
  const send = () => document.querySelector('#send')!

  it.each([0, 1, 120, 300, 500, 999])(
    'a tap at %i ms sends nothing',
    async (ms) => {
      await back()
      await wait(ms)
      pointer('pointerdown', send())
      pointer('pointerup', send())
      click(send())
      expect(sent).toBe(0)
    }
  )

  it('a tap at 1,000 ms sends once', async () => {
    await back()
    await wait(1_000)
    pointer('pointerdown', send())
    pointer('pointerup', send())
    click(send())
    expect(sent).toBe(1)
  })

  it.each([
    [990, 110],
    [10, 3_000],
  ])(
    'a finger that went down at %i ms and up %i ms later sends nothing; the next tap does',
    async (down, held) => {
      await back()
      await wait(down)
      pointer('pointerdown', send())
      await wait(held)
      pointer('pointerup', send())
      click(send())
      expect(sent).toBe(0)
      await wait(100)
      pointer('pointerdown', send())
      pointer('pointerup', send())
      click(send())
      expect(sent).toBe(1)
    }
  )

  it('Enter kept down over the second sends nothing, however often it repeats', async () => {
    await back()
    await wait(600)
    key('keydown', send())
    click(send(), 0)
    for (let n = 0; n < 40; n++) {
      await wait(50)
      key('keydown', send(), true)
      click(send(), 0)
    }
    expect(sent).toBe(0)
    key('keyup', send())
    await wait(100)
    key('keydown', send())
    click(send(), 0)
    expect(sent).toBe(1)
  })

  // Its first keydown was before the return, so only its repeats are heard.
  it('Enter that was down before sends nothing until it is up and pressed again', async () => {
    await become(HERE)
    await open()
    await wait(1_000)
    await become(CHECKED)
    key('keydown', title()!)
    await wait(500)
    await become(HERE)
    for (let n = 0; n < 40; n++) {
      await wait(50)
      key('keydown', send(), true)
      click(send(), 0)
    }
    expect(sent).toBe(0)
    key('keyup', send())
    await wait(100)
    key('keydown', send())
    click(send(), 0)
    expect(sent).toBe(1)
  })

  it('Space that was down before sends nothing as it comes up', async () => {
    await become(HERE)
    await open()
    await wait(1_000)
    await become(CHECKED)
    key('keydown', title()!, false, ' ')
    await wait(500)
    await become(HERE)
    for (let n = 0; n < 30; n++) {
      await wait(50)
      key('keydown', send(), true, ' ')
    }
    // Space presses a button when it comes up.
    key('keyup', send(), false, ' ')
    click(send(), 0)
    expect(sent).toBe(0)
    await wait(400)
    key('keydown', send(), false, ' ')
    key('keyup', send(), false, ' ')
    click(send(), 0)
    expect(sent).toBe(1)
  })

  // Where the system repeats no key, nothing is heard of it until it is up.
  it('Space that was down before and never repeats sends nothing as it comes up', async () => {
    await become(HERE)
    await open()
    await wait(1_000)
    await become(CHECKED)
    key('keydown', title()!, false, ' ')
    await wait(500)
    await become(HERE)
    await wait(1_500)
    key('keyup', send(), false, ' ')
    click(send(), 0)
    expect(sent).toBe(0)
    await wait(400)
    key('keydown', send(), false, ' ')
    key('keyup', send(), false, ' ')
    click(send(), 0)
    expect(sent).toBe(1)
  })

  // A screen reader's own keys stay down while the reader moves through the
  // sheet, and its press on a button comes with neither key nor finger.
  it.each(['Control', 'Alt', 'CapsLock', 'Tab'])(
    '%s kept down refuses no assistive press after the second',
    async (name) => {
      await back()
      await wait(500)
      key('keydown', title()!, false, name)
      await wait(499)
      click(send(), 0)
      expect(sent).toBe(0)
      await wait(1)
      click(send(), 0)
      expect(sent).toBe(1)
    }
  )

  it('Control that was down before, and comes up in the second, refuses none after it', async () => {
    await back()
    await wait(900)
    key('keyup', title()!, false, 'Control')
    await wait(99)
    click(send(), 0)
    expect(sent).toBe(0)
    await wait(1)
    click(send(), 0)
    expect(sent).toBe(1)
  })

  it('a key that came up outside the window does not refuse a later press', async () => {
    await back()
    await wait(500)
    key('keydown', send())
    click(send(), 0)
    leaveWindow()
    await wait(5_000)
    click(send(), 0)
    expect(sent).toBe(1)
  })

  it('a key that is still down when the window has the focus again sends nothing', async () => {
    await back()
    await wait(500)
    key('keydown', send())
    click(send(), 0)
    leaveWindow()
    await wait(5_000)
    for (let n = 0; n < 20; n++) {
      key('keydown', send(), true)
      click(send(), 0)
      await wait(50)
    }
    expect(sent).toBe(0)
  })

  it('a field that loses the focus lets no key go', async () => {
    await back()
    await wait(500)
    key('keydown', send())
    click(send(), 0)
    document.querySelector('input')!.dispatchEvent(new FocusEvent('blur'))
    await wait(1_000)
    click(send(), 0)
    expect(sent).toBe(0)
  })

  it('an assistive press, which has no finger or key, waits the second and then counts', async () => {
    await back()
    await wait(999)
    click(send(), 0)
    expect(sent).toBe(0)
    await wait(1)
    click(send(), 0)
    expect(sent).toBe(1)
  })

  it('an earlier tap that was refused does not refuse an assistive press later', async () => {
    await back()
    await wait(500)
    pointer('pointerdown', send())
    pointer('pointerup', send())
    click(send())
    // For a second after a finger, a click with no count is the finger's
    // (system/pressGuard.ts).
    await wait(1_001)
    click(send(), 0)
    expect(sent).toBe(1)
  })

  it('Close works at once', async () => {
    await back()
    await act(async () => {
      pointer('pointerdown', button('Close')!)
      pointer('pointerup', button('Close')!)
      click(button('Close')!)
    })
    expect(sheetStack.isOpen('own-sheet')).toBe(false)
  })

  it.each(PRESSES)(
    '%s on an action in the footer waits the second too',
    async (_, press) => {
      await become(HERE)
      await open('own-footer')
      await wait(1_000)
      await become(CHECKED)
      await wait(500)
      await become(HERE)
      for (const step of [0, 120, 180, 200, 499]) {
        await wait(step)
        press(document.querySelector('#pay')!)
        expect(sent).toBe(0)
      }
      await wait(1_001)
      press(document.querySelector('#pay')!)
      expect(sent).toBe(1)
    }
  )

  // At 0, 120, 300, 500 and 999 ms. The button beside it stays held, also for
  // the second press of a double tap that began on the way out.
  describe.each(['own-sheet', 'own-footer'])('a way out in %s', (id) => {
    it.each(PRESSES)(
      '%s on it works at once, and opens nothing for the button that sends',
      async (_, press) => {
        await become(HERE)
        await open(id)
        await wait(1_000)
        await become(CHECKED)
        await wait(500)
        await become(HERE)
        const sends = () => document.querySelector('#send, #pay')!
        // A finger lands on the words in the button.
        const out = () => {
          const found = button('Not now')!
          return found.firstElementChild ?? found
        }
        let presses = 0
        for (const step of [0, 120, 180, 200, 499]) {
          await wait(step)
          press(out())
          expect(left).toBe(++presses)
          press(sends())
          expect(sent).toBe(0)
        }
      }
    )
  })

  it('a sheet that never left holds nothing', async () => {
    await become(HERE)
    await open()
    await wait(1_000)
    pointer('pointerdown', send())
    pointer('pointerup', send())
    click(send())
    expect(sent).toBe(1)
  })
})

describe('whose a sheet is', () => {
  const OPEN_TO_ALL = [
    'sign-in',
    'read-share',
    'read-no-key-tip',
    'read-wallet-tip',
    'writer-share',
    'write-wallet',
    'first-tip',
    'write-publish',
    'you-passkeys',
  ]

  it('every declared sheet is an account’s, but for these', async () => {
    await import('@/shell/firstTip')
    await import('@/components/pocket/walletSheet')
    await import('@/components/pocket/wordsSheet')
    const all = Object.keys(declarations)
    expect(all).toEqual(expect.arrayContaining(OPEN_TO_ALL))
    expect(all.filter((id) => !belongsToAccount(id)).sort()).toEqual(
      [...OPEN_TO_ALL].sort()
    )
    expect(belongsToAccount('a-sheet-of-tomorrow')).toBe(true)
  })

  it('the title of an account’s sheet names nothing when its account is not here', () => {
    const titles = Object.entries(declarations)
      .filter(([id]) => belongsToAccount(id) && !id.startsWith('own-'))
      .map(([id, { title: said }]) => [
        id,
        typeof said === 'function' ? said(null as never) : said,
      ])
    expect(Object.fromEntries(titles)).toEqual({
      'add-money': 'Add money',
      'balance-withdraw': 'Withdraw your balance',
      'confirm-you': 'Confirm it’s you',
      'pocket-exact-amount': 'Exact amount',
      'pocket-receipt': 'Receipt',
      'pocket-wallet': 'Your earnings wallet',
      'quick-tips': 'Quick tips',
      'saved-tip': 'Saved, not sent',
      'tipped-words': 'Words readers tipped',
      withdraw: 'Withdraw',
      'write-article-details': 'Article details',
      'you-delete': 'Delete your account',
      'you-feedback': 'Send feedback',
      'you-profile': 'Profile',
    })
  })

  it.each(OPEN_TO_ALL)('%s goes on, whoever is here', async (id) => {
    const was = declarations[id]
    declarations[id] = {
      title: () => 'Open to all',
      load: async () => ({ default: PrivateBody as never }),
    }
    const { forgetSheet } = await import('@/shell/sheets/loadSheet')
    forgetSheet(id)
    await preloadSheet(id)
    try {
      await become(HERE)
      await open(id)
      for (const next of [
        CHECKED,
        OUT,
        { view: 'current', pair: 'b|2' } as const,
      ]) {
        await become(next)
        expect(sheetStack.isOpen(id)).toBe(true)
        expect(document_()).toContain(SECRET)
      }
      expect(runs).toEqual(['starts', 'open'])
    } finally {
      await act(async () => sheetStack.closeAll())
      await wait(300)
      forgetSheet(id)
      if (was) declarations[id] = was
      else delete declarations[id]
    }
  })

  it('a sheet that a surface draws itself is an account’s too', async () => {
    registerSheet('own-registered', ({ open: isOpen }) =>
      h('div', null, isOpen ? SECRET : 'closing')
    )
    await become(HERE)
    await open('own-registered')
    expect(document_()).toContain(SECRET)
    inOneCommit(CHECKED)
    expectNothing()
    await become(HERE)
    expect(document_()).toContain(SECRET)
    inOneCommit(OUT)
    expectNothing()
    await wait(300)
    expect(sheetStack.get()).toEqual([])
  })

  it('and takes no press for a second when it comes back, in it or beside it', async () => {
    const { Sheet } = await import('@/system/components/Sheet')
    registerSheet('own-drawn', ({ open: isOpen, onClose }) =>
      h(
        Sheet,
        { open: isOpen, onClose, title: 'A tip' } as never,
        h('button', { id: 'drawn', onClick: () => sent++ }, 'Send')
      )
    )
    const drawn = () => document.querySelector('#drawn')!
    const page = () => document.querySelector('#under')!
    await become(HERE)
    await open('own-drawn')
    // As the reader opened it, it takes presses at once.
    click(drawn(), 0)
    expect(sent).toBe(1)
    await wait(1_000)
    await become(CHECKED)
    await wait(500)
    await become(HERE)
    for (const step of [0, 120, 180, 200, 499]) {
      await wait(step)
      tap(drawn())
      key('keydown', drawn())
      click(drawn(), 0)
      key('keyup', drawn())
      click(page(), 0)
      expect([sent, under]).toEqual([1, 0])
    }
    await wait(1)
    key('keydown', drawn())
    click(drawn(), 0)
    key('keyup', drawn())
    expect(sent).toBe(2)
    await wait(400)
    tap(drawn())
    expect(sent).toBe(3)
  })
})
