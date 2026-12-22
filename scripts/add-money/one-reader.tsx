/**
 * A prepared request belongs to one signed-in reader and one linked wallet.
 * When either changes before the request is sent, no wallet is asked and
 * nothing is sent: the sheet starts again with a new review for whoever is
 * signed in now, or it closes. With nobody signed in it says so. These are the cases every sheet that asks a
 * wallet for something of the balance goes through (`one-reader-*.test.tsx`,
 * a file each), on the emulated wallet and Stellar testnet of the browser
 * fixture: no network, no keys.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import {
  SIGNED_OUT_UNSENT,
  SIGN_IN_FOR_BALANCE,
} from '@/components/pocket/copy'
import type { Sender } from '@/lib/addMoney/devices'
import type {
  AddMoneyServices,
  PreparedRequest,
  Reading,
} from '@/lib/addMoney/services'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

/** Signed out, as the balance reads it. */
const NOBODY = { userId: null, address: null, status: 'none' } as const
const WAITING = 'Waiting for Stellar testnet to confirm.'
const OTHER = 'GOTHER' + 'X'.repeat(46) + 'WXYZ'

let host: HTMLDivElement
let act: typeof import('react').act
let leave = () => {}
let again = async () => {}

/** What the balance reads instead of the first reader's own; `unknown`: a
 * read with no answer yet. */
let instead: Partial<Reading> | 'unknown' | null = null
/** The client's own latest answer, when no render has shown it yet. */
let unseen: Sender | null | undefined
const listeners = new Set<() => void>()
export const read = (reading: typeof instead) =>
  act(async () => {
    instead = reading
    listeners.forEach((changed) => changed())
  })

export const log = {
  /** The linked wallet each request was prepared for. */
  prepared: [] as string[],
  /** The requests the wallet was asked to approve. */
  asked: [] as string[],
  sent: [] as string[],
  dropped: 0,
  stopped: [] as [number, string][],
  closed: 0,
}
beforeEach(() => {
  instead = null
  unseen = undefined
  Object.assign(log, {
    prepared: [],
    asked: [],
    sent: [],
    dropped: 0,
    stopped: [],
    closed: 0,
  })
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  leave()
  host.remove()
  sessionStorage.clear()
  localStorage.clear()
})

export type Sheet = {
  name: string
  search: string
  /** The sheet, from the module copy of this test. */
  element: (
    services: AddMoneyServices,
    close: () => void
  ) => Promise<ReactElement>
  /** A press the sheet needs before its review. */
  first?: string
  /** The press that asks the wallet. */
  confirm: string | RegExp
  /** Closes on a change, as what it names is not the next reader's. */
  ends?: true
  /** The line when it opens signed out: to sign in for the balance, if none. */
  signedOut?: string
  /** The line, signed out, of a request with no known outcome. */
  unknown?: string
  /** What it says of a confirmed request, signed out. */
  confirmed?: string
}

export const run = (ms: number) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms))
  })
export const until = (test: () => void) =>
  vi.waitFor(
    async () => {
      await run(20)
      test()
    },
    { timeout: 4_000, interval: 5 }
  )
export const button = (name: string | RegExp) =>
  [...host.querySelectorAll('button')].find((b) => {
    const said = (b.textContent ?? '').trim()
    return typeof name === 'string' ? said === name : name.test(said)
  })
/** As a keyboard does: a click with no pointer is never held. */
export const click = (target: HTMLElement) => act(async () => target.click())
export const press = async (name: string | RegExp) => {
  await until(() => expect(button(name), host.textContent!).toBeDefined())
  await click(button(name)!)
}

/** Opens the sheet up to its review. */
export async function open(
  sheet: Sheet,
  over: (emulated: AddMoneyServices) => Partial<AddMoneyServices> = () => ({}),
  signedOut = false
) {
  if (signedOut) instead = NOBODY
  vi.resetModules()
  history.replaceState(null, '', `/?${sheet.search}`)
  const react = await import('react')
  const { createRoot } = await import('react-dom/client')
  act = react.act
  const { emulatedServices, readingNow } =
    await import('../../e2e/fixtures/add-money/emulated')
  const shown = (reading: Reading): Reading | undefined =>
    instead === 'unknown' ? undefined : { ...reading, ...instead }
  const id = (prepared: PreparedRequest) => prepared.requestId
  const services: AddMoneyServices = {
    ...emulatedServices,
    useReading() {
      const reading = emulatedServices.useReading()!
      const other = react.useSyncExternalStore(
        (changed) => {
          listeners.add(changed)
          return () => listeners.delete(changed)
        },
        () => instead
      )
      return other === 'unknown' ? undefined : { ...reading, ...other }
    },
    reader() {
      if (unseen !== undefined) return unseen
      const now = shown(readingNow())
      return now?.userId && now.address
        ? { userId: now.userId, address: now.address }
        : null
    },
    async prepare(op, address) {
      log.prepared.push(address)
      const prepared = await emulatedServices.prepare(op, address)
      return { ...prepared, requestId: `request ${log.prepared.length}` }
    },
    approve(prepared, address, consent) {
      log.asked.push(id(prepared))
      return emulatedServices.approve(prepared, address, consent)
    },
    submit(signed, prepared) {
      log.sent.push(id(prepared))
      return emulatedServices.submit(signed, prepared)
    },
    drop() {
      log.dropped++
    },
    async stopKey(keyId, address) {
      log.stopped.push([keyId, address])
      return emulatedServices.stopKey(keyId, address)
    },
    ...over(emulatedServices),
  }
  const close = () => {
    log.closed++
  }
  const show = async () => {
    const body = await sheet.element(services, close)
    const root = createRoot(host)
    leave = () => act(() => root.unmount())
    await act(async () => root.render(body))
  }
  /** Closed and opened again, on the same page. */
  again = async () => {
    leave()
    await show()
  }
  await show()
  if (!signedOut) await toReview(sheet)
  expect(log.asked).toEqual([])
}

async function toReview(sheet: Sheet) {
  if (sheet.first) await press(sheet.first)
  await until(() =>
    expect(button(sheet.confirm), host.textContent!).toBeDefined()
  )
}

/** Nothing of the first request goes on: the sheet closed, or it shows a
 * new review of a request prepared for `address`. */
async function startsAgain(sheet: Sheet, address: string) {
  if (sheet.ends) {
    expect(log.closed).toBe(1)
    expect(log.prepared).toHaveLength(1)
    return
  }
  await toReview(sheet)
  expect(log.closed).toBe(0)
  expect(log.prepared).toHaveLength(2)
  expect(log.prepared[1]).toBe(address)
}

const status = () => host.querySelector('[role="status"]')?.textContent?.trim()

/** Signed out, the sheet says one line, with a way to sign in and come back
 * to this page, and Close: no amount and no wallet. */
async function saysSignedOut(line: string) {
  await until(() => expect(status()).toBe(line))
  const signIn = [...host.querySelectorAll('a')]
  expect(signIn.map((a) => a.textContent?.trim())).toEqual(['Sign in'])
  expect(signIn[0]!.getAttribute('href')).toBe('/login?returnTo=%2F')
  namesNothing()
}
function namesNothing() {
  const buttons = [...host.querySelectorAll('button')]
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Close'])
  expect(host.textContent).not.toMatch(/XLM|\$|GABC|WXYZ|Albedo/)
  expect(log.closed).toBe(0)
}

const CHANGES: [string, Partial<Reading>][] = [
  [
    'another account with another wallet',
    { userId: 'another', address: OTHER },
  ],
  ['another account that reads the same wallet', { userId: 'another' }],
  ['another wallet of the same account', { address: OTHER }],
]

/** The first reader and their wallet, as the fixture reads them. */
export async function reader(): Promise<Sender> {
  const { readingNow } = await import('../../e2e/fixtures/add-money/emulated')
  const { userId, address } = readingNow()
  return { userId, address: address! }
}

export function oneReaderCases(sheet: Sheet) {
  describe(`${sheet.name}: a request belongs to the reader and wallet it was made for`, () => {
    for (const [what, change] of CHANGES)
      it(`${what}, before the press: the old review is gone at once`, async () => {
        await open(sheet)
        const { address } = await reader()
        await read(change)
        // Not one paint with the old review.
        if (!sheet.ends) expect(button(sheet.confirm)).toBeUndefined()
        await startsAgain(sheet, change.address ?? address)
        expect(log.asked).toEqual([])
        expect(log.stopped).toEqual([])
        if (sheet.ends) return
        await press(sheet.confirm)
        // The connected wallet is the first reader's: asked only when it is
        // still the linked one, and then for the new request.
        expect(log.asked).toEqual(change.address ? [] : ['request 2'])
      })

    it('a change while the wallet is open: what it approves is dropped unsent', async () => {
      await open(sheet)
      await press(sheet.confirm)
      await until(() => expect(log.asked).toEqual(['request 1']))
      await read({ userId: 'another', address: OTHER })
      await startsAgain(sheet, OTHER)
      await run(600)
      expect(log.sent).toEqual([])
      expect(log.asked).toEqual(['request 1'])
      if (!sheet.ends) expect(log.dropped).toBe(1)
    })

    it('a change no render has shown, at the press: no wallet is asked', async () => {
      await open(sheet)
      const own = await reader()
      unseen = { userId: 'another', address: own.address }
      await press(sheet.confirm)
      await run(50)
      expect(log.asked).toEqual([])
      expect(log.stopped).toEqual([])
      await startsAgain(sheet, own.address)
    })

    it('a change no render has shown, as the wallet answers: nothing is sent', async () => {
      await open(sheet)
      const own = await reader()
      await press(sheet.confirm)
      await until(() => expect(log.asked).toEqual(['request 1']))
      unseen = { userId: own.userId, address: OTHER }
      await until(() => expect(log.dropped).toBe(1))
      await startsAgain(sheet, own.address)
      expect(log.sent).toEqual([])
    })

    it('signed out before the press: it says so, and that nothing was sent', async () => {
      await open(sheet)
      await read(NOBODY)
      // Not one paint with the old review.
      expect(button(sheet.confirm)).toBeUndefined()
      await saysSignedOut(SIGNED_OUT_UNSENT)
      await run(100)
      expect(log.asked).toEqual([])
      expect(log.stopped).toEqual([])
      expect(log.prepared).toHaveLength(1)
      await press('Close')
      expect(log.closed).toBe(1)
    })

    it('signed out while the wallet is open: nothing is sent, and the same reader starts again', async () => {
      await open(sheet)
      const { address } = await reader()
      await press(sheet.confirm)
      await until(() => expect(log.asked).toEqual(['request 1']))
      await read(NOBODY)
      // Quick tips are stopped on the press itself, before the wallet.
      const line = sheet.ends ? SIGN_IN_FOR_BALANCE : SIGNED_OUT_UNSENT
      await saysSignedOut(line)
      await run(600)
      await saysSignedOut(line)
      expect(log.sent).toEqual([])
      expect(log.prepared).toHaveLength(1)
      await read(null)
      await startsAgain(sheet, address)
    })

    it('signed out once it is sent: followed until Stellar testnet confirms it', async () => {
      await open(sheet)
      window.__chain.holdPoll = true
      await press(sheet.confirm)
      await until(() => expect(log.sent).toEqual(['request 1']))
      await read(NOBODY)
      expect(status()).toBe(WAITING)
      if (!sheet.ends) namesNothing()
      // Past the pause before the held answer.
      await run(600)
      await act(async () => window.__chain.answerPoll())
      if (sheet.confirmed) {
        await until(() => expect(host.textContent).toContain(sheet.confirmed))
        expect(host.textContent).not.toMatch(/XLM|\$|GABC|WXYZ|Albedo/)
      } else
        await saysSignedOut(
          `Stellar testnet confirmed it. ${SIGN_IN_FOR_BALANCE}`
        )
      expect(log.closed).toBe(0)
      expect(log.prepared).toHaveLength(1)
    })

    it('signed out once it is sent, then refused: it does not say that nothing was sent', async () => {
      await open(sheet)
      window.__chain.holdPoll = true
      window.__wallet.next = 'poll-fail'
      await press(sheet.confirm)
      await until(() => expect(log.sent).toEqual(['request 1']))
      await read(NOBODY)
      expect(status()).toBe(WAITING)
      await run(600)
      await act(async () => window.__chain.answerPoll())
      await saysSignedOut(sheet.unknown ?? SIGN_IN_FOR_BALANCE)
      expect(log.prepared).toHaveLength(1)
    })

    // A withdrawal has no second review: it is followed again by its note.
    if (!sheet.ends && !sheet.unknown)
      it('signed out at a review after an answer that did not arrive: it does not say that nothing was sent', async () => {
        await open(sheet)
        window.__chain.pollUnanswered = true
        await press(sheet.confirm)
        await press('Try again')
        await toReview({ ...sheet, first: undefined })
        await read(NOBODY)
        await saysSignedOut(SIGN_IN_FOR_BALANCE)
        expect(log.sent).toEqual(['request 1'])
      })

    if (!sheet.ends) {
      it('refused before it is sent, then signed out: nothing was sent, and it says so', async () => {
        await open(sheet, () => ({
          submit: async () => {
            const { StepError } = await import('@/lib/addMoney/services')
            throw new StepError({ kind: 'failed' })
          },
        }))
        await press(sheet.confirm)
        await until(() => expect(button('Try again')).toBeDefined())
        await read(NOBODY)
        await saysSignedOut(SIGNED_OUT_UNSENT)
      })

      it('refused by the network as it is sent, then signed out: it does not say that nothing was sent', async () => {
        await open(sheet, () => ({ poll: async () => 'FAILED' as const }))
        await press(sheet.confirm)
        await until(() => expect(button('Try again')).toBeDefined())
        expect(log.sent).toEqual(['request 1'])
        await read(NOBODY)
        await saysSignedOut(sheet.unknown ?? SIGN_IN_FOR_BALANCE)
      })
    }

    it('sent, closed and opened again before the answer, then signed out: it does not say that nothing was sent', async () => {
      await open(sheet)
      window.__chain.holdPoll = true
      await press(sheet.confirm)
      await until(() => expect(log.sent).toEqual(['request 1']))
      await run(600)
      await again()
      // Its review, or the same withdrawal followed by its note.
      await run(500)
      await read(NOBODY)
      expect(host.textContent).not.toContain('nothing was sent')
      expect(host.textContent).toMatch(/Sign in to see|Waiting for Stellar/)
      await act(async () => window.__chain.answerPoll())
      await run(600)
      expect(host.textContent).not.toContain('nothing was sent')
      expect(log.sent).toEqual(['request 1'])
    })

    it('opened signed out: a way to sign in, and it goes on once someone is here', async () => {
      await open(sheet, undefined, true)
      await saysSignedOut(sheet.signedOut ?? SIGN_IN_FOR_BALANCE)
      expect(log.prepared).toEqual([])
      await read(null)
      await toReview(sheet)
      expect(log.prepared).toHaveLength(1)
      expect(log.closed).toBe(0)
    })

    // The first reader's wallet window is still open when another reader
    // signs in, and closes unanswered after that.
    for (const listed of sheet.ends ? [false] : [false, true])
      it(`a wallet that refuses to connect after a change${listed ? ', with the next reader at their own wallets' : ''}: the sheet stays where it is`, async () => {
        const waiting: ((why: unknown) => void)[] = []
        await open(sheet, () => ({
          connection: () => null,
          connect: () =>
            new Promise((_, refuse) => {
              waiting.push(refuse)
            }),
        }))
        const { StepError } = await import('@/lib/addMoney/services')
        const row = () => button(/Albedo/)
        const choose = async () => {
          await press(sheet.confirm)
          await until(() => expect(row(), host.textContent!).toBeDefined())
          await click(row()!)
        }
        await choose()
        expect(waiting).toHaveLength(1)
        await read({ userId: 'another', address: OTHER })
        await startsAgain(sheet, OTHER)
        if (listed) {
          // Past the time in which a second press counts as the first one.
          await run(1_000)
          await choose()
          expect(waiting).toHaveLength(2)
        }
        const before = host.innerHTML
        await act(async () => waiting[0]!(new StepError({ kind: 'cancelled' })))
        await run(50)
        expect(host.innerHTML).toBe(before)
        if (sheet.ends) return
        expect(row() !== undefined).toBe(listed)
        expect(host.textContent).not.toContain('GABC')
      })

    it('the same reader read again, or not known for a moment, changes nothing', async () => {
      await open(sheet)
      for (const reading of [{}, 'unknown', null] as const) await read(reading)
      await press(sheet.confirm)
      await until(() => expect(log.asked).toEqual(['request 1']))
      for (const reading of [{}, 'unknown', null] as const) await read(reading)
      await until(() => expect(log.sent).toEqual(['request 1']))
      // Its note is written: the next test starts without one.
      await run(100)
      expect(log.prepared).toHaveLength(1)
      expect(log.closed).toBe(0)
      expect(log.dropped).toBe(0)
    })
  })
}
