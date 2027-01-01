// @vitest-environment happy-dom
/**
 * What a person typed in the open Profile sheet is still there when the page
 * has asked again whether their sign-in stands, and the answer is yes. The
 * sheet is covered until the server has given their profile again, and
 * nothing typed outlives the account.
 */
import { createElement as h } from 'react'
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

beforeAll(async () => void (await preloadSheet('you-profile')), 60_000)
beforeEach(async () => {
  saved = PROFILE
  changes = []
  reads = liveReads(({ name }) =>
    name === 'users:getCurrentUser' ? saved : { status: 'available' }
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

const typeAll = async () => {
  for (const [label, text] of TYPED) await type(field(label)!, text)
  await wait(300)
  await wait(0)
  expect(dialog()!.textContent).toContain('reader_anew is free')
}
const typed = () => TYPED.map(([label]) => field(label)?.value)
const SECOND = () => 1_000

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
