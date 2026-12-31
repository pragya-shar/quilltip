// @vitest-environment happy-dom
/**
 * While the page asks again whether the sign-in still stands, and until the
 * body's own read has answered again, an open sheet runs on with the last
 * answer of the same account (shell/sheets/useKeptAnswer.ts). It is covered
 * for all of that time: a kept answer is never on the page.
 */
import { act, createElement as h, Fragment, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { SHEET_DECLARATIONS } from '@/shell/sheets'
import { preloadSheet } from '@/shell/sheets/loadSheet'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { KeptAnswers, useKeptAnswer } from '@/shell/sheets/useKeptAnswer'
import { sheetStack } from '@/shell/sheetStack'
import {
  ANOTHER,
  CHECKED,
  HERE,
  NEW_SESSION,
  OUT,
  PRESSES,
  become,
  button,
  closePage,
  covered,
  dialog,
  document_,
  frames,
  inOneCommit,
  open,
  openPage,
  wait,
} from './account-page'

vi.mock('convex/react', () => ({}))

let sent: string[] = []
/** What the body's live read says now; undefined: no answer yet. */
let live: string | undefined
/** Which article, say, that read is about. */
let subject = 'first'
let tell: () => void = () => {}
const answer = (next: string | undefined) =>
  act(async () => {
    live = next
    tell()
  })

function Form({ of, leave }: { of: string; leave: () => void }) {
  const [step, setStep] = useState(1)
  return h(
    'div',
    null,
    h('p', null, `${of}, step ${step}`),
    h('button', { type: 'button', onClick: () => setStep((n) => n + 1) }, 'On'),
    h('button', { type: 'button', onClick: () => sent.push(of) }, 'Send'),
    h(
      'button',
      { type: 'button', 'data-leaves': '', onClick: leave },
      'Not now'
    )
  )
}
function Body({ footer, close }: SheetBodyProps<unknown>) {
  const [, again] = useState(0)
  tell = () => again((n) => n + 1)
  const shown = useKeptAnswer(live, live !== undefined, subject)
  if (shown === undefined) return h('p', null, 'Loading it.')
  return h(
    Fragment,
    null,
    h(Form, { of: shown, leave: close }),
    footer &&
      createPortal(h('button', { type: 'button' }, 'Its action'), footer)
  )
}

beforeAll(async () => {
  const load = async () => ({ default: Body as never })
  SHEET_DECLARATIONS['own-read'] = {
    title: (props: unknown) => (props ? 'Of the account' : 'A sheet'),
    footer: true,
    load,
  }
  // Open to everyone (shell/sheets/sheetOwner.ts).
  SHEET_DECLARATIONS['read-share'] = { title: 'A page', load }
  await preloadSheet('own-read')
  await preloadSheet('read-share')
}, 60_000)

beforeEach(async () => {
  openPage()
  sent = []
  live = 'Of reader A'
  subject = 'first'
  await become(HERE)
})
afterEach(closePage)

const toStepTwo = async () => {
  await open('own-read')
  await act(async () => button('On')!.click())
  expect(document_()).toContain('Of reader A, step 2')
}
/** The check starts, and the body's read has no answer from then on. */
const check = async () => {
  live = undefined
  await become(CHECKED)
}
const WORDS = ['Of reader A', 'Of the account', 'Its action', 'Loading it.']
/** What the cover says. */
const said = () =>
  document.querySelector('[data-sheet-checked] [role="status"]')!.textContent
const nothingOfIt = (drawn = document_()) => {
  for (const words of WORDS) expect(drawn).not.toContain(words)
}

describe('the same reader', () => {
  it.each([
    ['in the same session', HERE],
    ['in a new session', NEW_SESSION],
  ])(
    'finds the sheet as it was once its read has answered, %s',
    async (_, back) => {
      await toStepTwo()
      await check()
      expect(covered()).toBe(true)
      nothingOfIt()

      frames.length = 0
      inOneCommit(back)
      await wait(1_000)
      expect(covered()).toBe(true)
      expect(said()).toBe('Loading.')
      // In no frame of that last round trip either.
      expect(frames.length).toBeGreaterThan(0)
      frames.forEach(nothingOfIt)

      await answer('Of reader A, now')
      expect(covered()).toBe(false)
      expect(document_()).toContain('Of the account')
      expect(button('Its action')).toBeDefined()
      // The step is kept, and what it is drawn from is the new answer.
      expect(document_()).toContain('Of reader A, now, step 2')
    }
  )

  it('finds it also after a second check, begun before the read answered', async () => {
    await toStepTwo()
    await check()
    await become(HERE)
    await wait(400)
    await become(CHECKED)
    await wait(400)
    await become(HERE)
    expect(covered()).toBe(true)
    nothingOfIt()
    await answer('Of reader A')
    expect(document_()).toContain('Of reader A, step 2')
  })

  it('presses nothing for a second once it is back, whatever the check took', async () => {
    await toStepTwo()
    await check()
    await become(HERE)
    await wait(5_000)
    await answer('Of reader A')
    for (const press of Object.values(PRESSES)) {
      await press(button('Send')!)
      await wait(300)
    }
    expect(sent).toEqual([])
    await wait(200)
    await PRESSES.finger(button('Send')!)
    expect(sent).toEqual(['Of reader A'])
  })

  it.each(Object.entries(PRESSES))(
    'leaves it by %s as soon as it is back, also long after the check',
    async (_, press) => {
      await toStepTwo()
      await check()
      await become(HERE)
      await wait(5_000)
      await answer('Of reader A')
      await press(button('Send')!)
      expect(sent).toEqual([])
      await press(button('Not now')!)
      expect(sheetStack.isOpen('own-read')).toBe(false)
      expect(sent).toEqual([])
    }
  )

  it('reads that the sign-in is checked while it is, and then that the sheet loads', async () => {
    await toStepTwo()
    await check()
    await wait(999)
    expect(said()).toBe('')
    await wait(1)
    expect(said()).toBe('Checking your sign-in.')

    await become(HERE)
    await wait(999)
    expect(said()).toBe('Checking your sign-in.')
    await wait(1)
    expect(said()).toBe('Loading.')
    await wait(60_000)
    expect(said()).toBe('Loading.')

    await become(CHECKED)
    await wait(1_000)
    expect(said()).toBe('Checking your sign-in.')
    await become(HERE)
    await answer('Of reader A')
    expect(covered()).toBe(false)
  })

  it('keeps a Close that works while the read never answers', async () => {
    await toStepTwo()
    await check()
    await become(HERE)
    await wait(60_000)
    expect(covered()).toBe(true)
    await act(async () => button('Close')!.click())
    await wait(1_000)
    expect(sheetStack.isOpen('own-read')).toBe(false)
    nothingOfIt()
  })

  it('sees the sheet at once when its read answered during the check', async () => {
    await toStepTwo()
    await check()
    await answer('Of reader A')
    expect(covered()).toBe(true)
    inOneCommit(HERE)
    expect(covered()).toBe(false)
    expect(document_()).toContain('Of reader A, step 2')
  })
})

// Whoever clicks twice on the button that opens a sheet meets its scrim with
// the second press (system/pressGuard.ts). A check can begin between the two.
describe('a double press on the button that opens it', () => {
  /** A finger or a mouse at a place: down, then its click. */
  const pressAt = (on: Element, x: number, y: number) =>
    act(async () => {
      const place = { bubbles: true, cancelable: true, clientX: x, clientY: y }
      on.dispatchEvent(new MouseEvent('pointerdown', place))
      on.dispatchEvent(new MouseEvent('pointerup', place))
      on.dispatchEvent(new MouseEvent('click', { ...place, detail: 1 }))
    })
  const under = () => document.getElementById('under')!
  /** The first press, the sheet it opens, and the check that covers it. */
  const covering = async (then: typeof HERE) => {
    await pressAt(under(), 100, 100)
    await toStepTwo()
    await check()
    await become(then)
    expect(covered()).toBe(true)
  }

  describe.each([
    ['the sign-in is checked', CHECKED],
    ['its read is awaited', HERE],
  ])('while %s', (_, then) => {
    it.each([0, 120, 300, 500])(
      'the second, %s ms later, closes nothing, and the sheet comes back as it was',
      async (gap) => {
        const pressed = vi.fn()
        await covering(then)
        under().addEventListener('click', pressed)
        frames.length = 0
        await wait(gap)
        await pressAt(dialog()!, 108, 95)
        await wait(2_000)
        expect(sheetStack.isOpen('own-read')).toBe(true)
        expect(document.querySelectorAll('dialog')).toHaveLength(1)
        expect(pressed).not.toHaveBeenCalled()
        for (const frame of [...frames, document_()]) nothingOfIt(frame)

        await become(HERE)
        await answer('Of reader A')
        expect(document_()).toContain('Of reader A, step 2')
        expect(sent).toEqual([])
      }
    )

    it('a press of its own on the scrim closes the sheet, with nothing of it in any frame', async () => {
      await covering(then)
      frames.length = 0
      await wait(1_000)
      await pressAt(dialog()!, 108, 95)
      expect(sheetStack.isOpen('own-read')).toBe(false)
      await wait(1_000)
      await answer('Of reader A')
      for (const frame of [...frames, document_()]) nothingOfIt(frame)
    })
  })
})

it('a read that lapses only after the check covers the sheet before the browser draws', async () => {
  await toStepTwo()
  await become(CHECKED)
  await become(HERE)
  expect(covered()).toBe(false)
  frames.length = 0
  await answer(undefined)
  expect(covered()).toBe(true)
  frames.forEach(nothingOfIt)
  nothingOfIt()
  // No check of the sign-in is named where there is none.
  await wait(999)
  expect(said()).toBe('')
  await wait(1)
  expect(said()).toBe('Loading.')
  await answer('Of reader A')
  expect(document_()).toContain('Of reader A, step 2')
})

describe('the answer is one account’s', () => {
  it.each([
    ['nobody', OUT],
    ['another account', ANOTHER],
  ])('the check ends with %s: no frame holds it', async (_, end) => {
    await toStepTwo()
    await check()
    frames.length = 0
    inOneCommit(end)
    expect(sheetStack.isOpen('own-read')).toBe(false)
    await wait(1_000)
    await answer('Of reader B')
    for (const frame of [...frames, document_()])
      expect(frame).not.toContain('Of reader A')
  })

  it.each([
    ['nobody', OUT],
    ['another account', ANOTHER],
  ])('the read itself gives it for no render with %s', async (_, end) => {
    await closePage()
    const given: (string | undefined)[] = []
    function Read() {
      given.push(useKeptAnswer(live, live !== undefined))
      return null
    }
    openPage(() => h(KeptAnswers.Provider, { value: () => {} }, h(Read)))
    await become(HERE)
    await check()
    expect(given.at(-1)).toBe('Of reader A')
    given.length = 0
    await become(end)
    await become(HERE)
    expect(given.length).toBeGreaterThan(1)
    expect(given.every((one) => one === undefined)).toBe(true)
  })

  it('a sheet opened next starts from nothing', async () => {
    await toStepTwo()
    await check()
    await become(ANOTHER)
    await wait(1_000)
    await open('own-read')
    expect(document_()).toContain('Loading it.')
    expect(document_()).not.toContain('Of reader A')
  })
})

describe('where no answer is kept', () => {
  it('a first opening shows its own loading line', async () => {
    live = undefined
    await open('own-read')
    expect(covered()).toBe(false)
    expect(document_()).toContain('Loading it.')
    await check()
    await become(HERE)
    expect(covered()).toBe(false)
    expect(document_()).toContain('Loading it.')
    await answer('Of reader A')
    expect(document_()).toContain('Of reader A, step 1')
  })

  it('a read of something else is not stood for', async () => {
    await toStepTwo()
    subject = 'second'
    await answer(undefined)
    expect(document_()).not.toContain('Of reader A')
    expect(document_()).toContain('Loading it.')
    subject = 'first'
    await answer(undefined)
    expect(document_()).toContain('Loading it.')
  })

  it('a sheet open to everyone keeps none, and is never covered', async () => {
    await open('read-share')
    expect(document_()).toContain('Of reader A, step 1')
    await check()
    expect(covered()).toBe(false)
    expect(document_()).not.toContain('Of reader A')
    expect(document_()).toContain('Loading it.')
  })
})
