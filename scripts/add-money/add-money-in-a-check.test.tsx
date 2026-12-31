// @vitest-environment happy-dom
/**
 * The open Add money sheet while the page asks again whether the reader's
 * sign-in stands. The amount they chose or typed is there afterwards, and
 * only then: the sheet is covered until their balance is read again. What
 * their wallet answers meanwhile sends nothing, and a "no" leads back to the
 * amounts. On the emulated wallet and Stellar testnet of the browser fixture:
 * no network, no keys.
 */
import { createElement as h, useSyncExternalStore } from 'react'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { AddMoneyServicesProvider } from '@/components/pocket/money/services'
import {
  StepError,
  type AddMoneyServices,
  type PreparedRequest,
} from '@/lib/addMoney/services'
import { REQUEST_ADDED_NOTHING } from '@/lib/addMoney/words'
import { preloadSheet } from '@/shell/sheets/loadSheet'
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
  field,
  frames,
  inOneCommit,
  open,
  openPage,
  type,
  wait,
} from '../system/account-page'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

let services: AddMoneyServices
/** Whether the reader's balance is read: not during the check, nor for one
 * round trip after it. */
let known = true
const told = new Set<() => void>()
const tell = async (next: boolean) => {
  const { act } = await import('react')
  await act(async () => {
    known = next
    told.forEach((changed) => changed())
  })
}
let prepared: { cents: string; withQuickTips: boolean }[] = []
let sent: string[] = []
/** The wallet's answer to what it is asked. */
let wallet: { yes(): void; no(): void }

beforeAll(async () => {
  history.replaceState(null, '', '/?connected&floor=1')
  const { emulatedServices, readingNow } =
    await import('../../e2e/fixtures/add-money/emulated')
  services = {
    ...emulatedServices,
    useReading() {
      const reading = emulatedServices.useReading()
      const now = useSyncExternalStore(
        (changed) => {
          told.add(changed)
          return () => told.delete(changed)
        },
        () => known
      )
      return now ? reading : undefined
    },
    reader() {
      const { userId, address } = readingNow()
      return known && address ? { userId, address } : null
    },
    async prepare(op, address) {
      if (op.kind === 'add')
        prepared.push({ cents: op.amount, withQuickTips: op.withQuickTips })
      return emulatedServices.prepare(op, address)
    },
    approve: (request: PreparedRequest) =>
      new Promise((answer, refuse) => {
        wallet = {
          yes: () => answer({ xdr: 'SIGNED', request } as never),
          no: () => refuse(new StepError({ kind: 'cancelled' })),
        }
      }),
    drop: () => {},
    async submit(_, request) {
      sent.push(request.requestId)
      return 'HASH'
    },
  }
  await preloadSheet('add-money')
}, 60_000)

beforeEach(async () => {
  known = true
  prepared = []
  sent = []
  openPage((page) => h(AddMoneyServicesProvider, { services, children: page }))
  await become(HERE)
  await open('add-money')
  await wait(2_000)
  expect(button(/^Review/), dialog()!.textContent!).toBeDefined()
})
afterEach(closePage)

const check = async () => {
  known = false
  await become(CHECKED)
}
const typeAmount = async () => {
  await PRESSES.finger(
    [...document.querySelectorAll('[role="radio"]')].find(
      (el) => el.textContent === 'Other'
    )!
  )
  await type(field('Amount in dollars')!, '7')
  await PRESSES.finger(button('In lumens')!)
  expect(button('Review $7')).toBeDefined()
}
const toWallet = async () => {
  await PRESSES.finger(button(/^Review/)!)
  await wait(3_000)
  await wait(1_000)
  await PRESSES.finger(button(/^Add \$/)!)
  await wait(0)
  expect(dialog()!.textContent).toContain('Open your wallet.')
}

/** The reader is here again, and their balance is not read yet: the sheet has
 * moved on under its cover, and shows neither where to nor why. */
const staysCovered = async () => {
  await wait(1_000)
  expect(covered()).toBe(true)
  expect(document_()).not.toMatch(/Review|Open your wallet/)
  expect(document_()).not.toContain(REQUEST_ADDED_NOTHING)
}

describe('the same reader', () => {
  it.each([
    ['in the same session', HERE],
    ['in a new session', NEW_SESSION],
  ])(
    'finds the amount they typed, once their balance is read, %s',
    async (_, back) => {
      await typeAmount()
      await check()
      frames.length = 0
      inOneCommit(back)
      await wait(1_000)
      expect(covered()).toBe(true)
      for (const frame of frames) expect(frame).not.toMatch(/Review|Amount in/)

      await tell(true)
      expect(covered()).toBe(false)
      expect(field('Amount in dollars')!.value).toBe('7')
      expect(button('Back to dollars')).toBeDefined()
      await wait(1_000)
      await PRESSES.finger(button('Review $7')!)
      expect(prepared).toHaveLength(1)
    }
  )

  it.each(Object.entries(PRESSES))(
    'presses nothing by %s as the amount comes back',
    async (_, press) => {
      await typeAmount()
      await check()
      await become(HERE)
      await wait(5_000)
      await tell(true)
      await wait(900)
      await press(button('Review $7')!)
      expect(prepared).toEqual([])
    }
  )

  it.each([
    ['during the check', async () => {}],
    ['before their balance is read again', () => become(HERE)],
  ])('a "no" in the wallet %s leads back to the amounts', async (_, then) => {
    await toWallet()
    await check()
    await then()
    wallet.no()
    await wait(0)
    await become(HERE)
    await staysCovered()
    await tell(true)
    await wait(1_000)
    expect(dialog()!.textContent).toContain(REQUEST_ADDED_NOTHING)
    expect(button(/^Review/)).toBeDefined()
    expect(sent).toEqual([])
  })

  it('a "yes" in the wallet during the check is not sent, then or later', async () => {
    await toWallet()
    await check()
    wallet.yes()
    await wait(0)
    await become(HERE)
    await staysCovered()
    await tell(true)
    await wait(30_000)
    expect(sent).toEqual([])
    expect(button(/^Review/)).toBeDefined()
  })
})

it.each([
  ['nobody', OUT],
  ['another account', ANOTHER],
])('the check ends with %s: no frame holds the amount', async (_, end) => {
  await typeAmount()
  await check()
  frames.length = 0
  inOneCommit(end)
  expect(sheetStack.isOpen('add-money')).toBe(false)
  await wait(2_000)
  await tell(true)
  for (const frame of [...frames, document_()])
    expect(frame).not.toMatch(/Review|Amount in dollars/)
  expect(prepared).toEqual([])
})
