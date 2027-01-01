// @vitest-environment happy-dom
/**
 * What a person typed in the open Profile sheet is still there when the page
 * has asked again whether their sign-in stands, and the answer is yes. The
 * sheet is covered until the server has given their profile again, and
 * nothing typed outlives the account.
 */
import { act, createElement as h } from 'react'
import { ConvexProvider } from 'convex/react'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { pendingProfile } from '@/lib/profile/pendingProfile'
import { preloadSheet } from '@/shell/sheets/loadSheet'
import { sheetStack } from '@/shell/sheetStack'
import {
  ANOTHER,
  CHECKED,
  HERE,
  OUT,
  PRESSES,
  become,
  button,
  closePage,
  covered,
  dialog,
  document_,
  field,
  frames,
  inOneCommit,
  liveReads,
  open,
  openPage,
  type,
  wait,
} from '../system/account-page'

vi.mock('convex/react', async (actual) => ({
  ...(await actual<typeof import('convex/react')>()),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
}))

const PROFILE = {
  username: 'reader_a',
  name: 'Reader A',
  bio: 'Reads on trains.',
  links: ['https://example.com/a'],
  avatar: null,
  passkeyAccount: false,
}
const TYPED = [
  ['Name', 'Reader Anew'],
  ['Handle', 'reader_anew'],
  ['One line about you', 'Reads on ferries.'],
  ['Link 1', 'https://example.com/anew'],
] as const

let saved: typeof PROFILE
let reads: ReturnType<typeof liveReads>
let changes: { name: string; args: unknown }[]
/** What the server says of a handle. */
let answer: 'available' | 'taken'

beforeAll(async () => void (await preloadSheet('you-profile')), 60_000)
beforeEach(async () => {
  saved = PROFILE
  changes = []
  answer = 'available'
  reads = liveReads(({ name }) =>
    name === 'users:getCurrentUser' ? saved : { status: answer }
  )
  Object.assign(reads, {
    mutation: async (change: never, args: unknown) => {
      const { getFunctionName } = await import('convex/server')
      changes.push({ name: getFunctionName(change), args })
      return { username: 'reader_anew' }
    },
  })
  openPage((page) => h(ConvexProvider, { client: reads as never }, page))
  await become(HERE)
  await open('you-profile')
  await wait(0)
  expect(field('Name')!.value).toBe('Reader A')
})
afterEach(async () => {
  await closePage()
  pendingProfile.clear()
})

const typeInAll = async () => {
  for (const [label, text] of TYPED) await type(field(label)!, text)
}
const typeAll = async () => {
  await typeInAll()
  await wait(300)
  await wait(0)
  expect(dialog()!.textContent).toContain('reader_anew is free')
}
const typed = () => TYPED.map(([label]) => field(label)?.value)
const SECOND = () => 1_000
const busy = () => button('Save')!.getAttribute('aria-busy') === 'true'
const sent = () => changes.map(({ name }) => name)

describe('the same reader', () => {
  it('finds every typed field, and Save sends what they say', async () => {
    await typeAll()
    reads.after = SECOND
    await become(CHECKED)
    await wait(30_000)
    // Changed on another device meanwhile.
    saved = { ...PROFILE, bio: 'Reads at night.' }
    frames.length = 0
    inOneCommit(HERE)
    await wait(999)
    expect(covered()).toBe(true)
    for (const frame of frames)
      for (const [, text] of TYPED) expect(frame).not.toContain(text)

    await wait(1)
    expect(covered()).toBe(false)
    expect(typed()).toEqual(TYPED.map(([, text]) => text))

    await wait(1_000)
    await PRESSES.finger(button('Save')!)
    await wait(0)
    expect(changes).toEqual([
      {
        name: 'users:updateProfile',
        args: {
          name: 'Reader Anew',
          bio: 'Reads on ferries.',
          links: ['https://example.com/anew'],
        },
      },
      { name: 'handles:changeHandle', args: { handle: 'reader_anew' } },
    ])
  })

  it('has their press on Save go on with the late answer about the handle', async () => {
    await typeAll()
    await become(CHECKED)
    reads.after = (name) => (name === 'handles:checkHandle' ? 2_000 : 0)
    await become(HERE)
    await wait(0)
    expect(covered()).toBe(false)
    await wait(1_000)
    await PRESSES.finger(button('Save')!)
    await wait(999)
    expect(busy()).toBe(true)
    expect(changes).toEqual([])
    await wait(1)
    expect(sent()).toEqual(['users:updateProfile', 'handles:changeHandle'])
    expect(sheetStack.isOpen('you-profile')).toBe(false)
  })

  it.each(Object.entries(PRESSES))(
    'presses nothing by %s as the form comes back',
    async (_, press) => {
      await typeAll()
      await become(CHECKED)
      reads.after = SECOND
      await become(HERE)
      await wait(1_000)
      await press(button('Save')!)
      expect(sheetStack.isOpen('you-profile')).toBe(true)
      expect(changes).toEqual([])
    }
  )
})

it.each([
  ['nobody', OUT],
  ['another account', ANOTHER],
])('the check ends with %s: nothing typed is in any frame', async (_, end) => {
  await typeAll()
  await become(CHECKED)
  frames.length = 0
  inOneCommit(end)
  expect(sheetStack.isOpen('you-profile')).toBe(false)
  await wait(2_000)
  for (const frame of [...frames, document_()])
    for (const [, text] of TYPED) expect(frame).not.toContain(text)
  expect(changes).toEqual([])
})

describe('Save pressed while the handle is still asked about', () => {
  // 300 ms after the last letter the question goes out; its answer takes 500.
  const HANDLE = 'handles:checkHandle'
  const HANDLE_CHANGE = 'handles:changeHandle'
  // Time as the page lives it. One long step draws only at its end: the
  // question would go out then, not 300 ms after the last letter.
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 50) await wait(Math.min(50, left))
  }
  const pressed = async (press = PRESSES.finger) => {
    reads.after = (name) => (name === HANDLE ? 500 : 0)
    await typeInAll()
    await pass(100)
    await press(button('Save')!)
    expect(busy()).toBe(true)
    expect(changes).toEqual([])
  }

  it.each(Object.entries(PRESSES))(
    'saves by %s once the handle is free, and only once',
    async (_, press) => {
      await pressed(press)
      // Pressed again, out of impatience.
      await pass(200)
      await press(button('Save')!)
      await pass(499)
      expect(sheetStack.isOpen('you-profile')).toBe(true)
      expect(changes).toEqual([])
      await wait(1)
      expect(sheetStack.isOpen('you-profile')).toBe(false)
      await pass(2_000)
      expect(changes).toEqual([
        {
          name: 'users:updateProfile',
          args: {
            name: 'Reader Anew',
            bio: 'Reads on ferries.',
            links: ['https://example.com/anew'],
          },
        },
        { name: HANDLE_CHANGE, args: { handle: 'reader_anew' } },
      ])
    }
  )

  it('goes to the handle when it is taken, and sends nothing', async () => {
    answer = 'taken'
    await pressed()
    await pass(700)
    expect(busy()).toBe(false)
    expect(document.activeElement).toBe(field('Handle'))
    expect(dialog()!.textContent).toContain('That handle is taken.')
    // The next handle is free: it is saved by the next press alone.
    answer = 'available'
    await type(field('Handle')!, 'reader_afresh')
    await pass(2_000)
    expect(changes).toEqual([])
    await PRESSES.finger(button('Save')!)
    await wait(0)
    expect(sent()).toEqual(['users:updateProfile', HANDLE_CHANGE])
  })

  it.each([
    ['a letter in another field', () => type(field('Name')!, 'Reader Ane')],
    ['a letter in the handle', () => type(field('Handle')!, 'reader_ane')],
    ['another link', () => PRESSES.finger(button('Add another link')!)],
    ['the way to a new photo', () => PRESSES.finger(button('Add a photo')!)],
  ])('is taken back by %s', async (_, change) => {
    await pressed()
    await change()
    expect(busy()).toBe(false)
    await pass(2_000)
    expect(sheetStack.isOpen('you-profile')).toBe(true)
    expect(changes).toEqual([])
    await PRESSES.finger(button('Save')!)
    await wait(0)
    expect(sent()).toEqual(['users:updateProfile', HANDLE_CHANGE])
  })

  it('is taken back when the sign-in is checked again', async () => {
    await pressed()
    await become(CHECKED)
    await pass(5_000)
    await become(HERE)
    await pass(5_000)
    expect(covered()).toBe(false)
    expect(typed()).toEqual(TYPED.map(([, text]) => text))
    expect(busy()).toBe(false)
    expect(changes).toEqual([])
  })

  it('sends nothing when the sign-in is checked as the answer comes', async () => {
    await pressed()
    await pass(699)
    // The answer and the check, in one commit.
    await act(async () => {
      vi.advanceTimersByTime(1)
      await become(CHECKED)
    })
    await pass(5_000)
    expect(changes).toEqual([])
    await become(HERE)
    await pass(5_000)
    expect(covered()).toBe(false)
    expect(changes).toEqual([])
    await PRESSES.finger(button('Save')!)
    await pass(2_000)
    expect(sent()).toEqual(['users:updateProfile', HANDLE_CHANGE])
  })

  it.each(Object.entries(PRESSES))(
    'holds a press by %s on the page for a second after the sheet closes',
    async (_, press) => {
      await pressed()
      await pass(700)
      expect(sheetStack.isOpen('you-profile')).toBe(false)
      const under = document.getElementById('under')!
      const reached = vi.fn()
      under.addEventListener('click', reached)
      await pass(950)
      await press(under)
      expect(reached).not.toHaveBeenCalled()
      await pass(50)
      await press(under)
      expect(reached).toHaveBeenCalledTimes(1)
    }
  )

  it('sends nothing once the sheet is closed, and leaves the next one open', async () => {
    await pressed()
    await pass(600)
    await PRESSES.finger(button('Close')!)
    expect(sheetStack.isOpen('you-profile')).toBe(false)
    await open('you-profile')
    // The answer comes while the closed sheet still leaves.
    await pass(100)
    expect(sheetStack.isOpen('you-profile')).toBe(true)
    await pass(2_000)
    expect(sheetStack.isOpen('you-profile')).toBe(true)
    expect(changes).toEqual([])
  })

  it('leaves the keyboard in the field they went to meanwhile', async () => {
    answer = 'taken'
    await pressed()
    await pass(200)
    await act(async () => field('One line about you')!.focus())
    await pass(500)
    expect(busy()).toBe(false)
    expect(dialog()!.textContent).toContain('That handle is taken.')
    expect(document.activeElement).toBe(field('One line about you'))
    await PRESSES.finger(button('Save')!)
    expect(document.activeElement).toBe(field('Handle'))
    expect(changes).toEqual([])
  })

  it('goes to the handle from Save too, pressed again after Enter', async () => {
    answer = 'taken'
    await pressed(async (save) => {
      await act(async () => field('Name')!.focus())
      await PRESSES.key(save)
    })
    await act(async () => button('Save')!.focus())
    await pass(700)
    expect(busy()).toBe(false)
    expect(document.activeElement).toBe(field('Handle'))
    expect(changes).toEqual([])
  })

  it('names another field that needs a change at once', async () => {
    reads.after = (name) => (name === HANDLE ? null : 0)
    await typeInAll()
    await type(field('Name')!, '')
    await PRESSES.finger(button('Save')!)
    expect(busy()).toBe(false)
    expect(document.activeElement).toBe(field('Name'))
    expect(field('Name')!.getAttribute('aria-invalid')).toBe('true')
  })
})
