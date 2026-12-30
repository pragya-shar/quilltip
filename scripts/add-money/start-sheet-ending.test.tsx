// @vitest-environment happy-dom
/**
 * How the sheet that starts a withdrawal ends: on the balance of the wallet
 * the start came from. The same account can confirm another wallet on
 * another device while this sheet waits, and that wallet's balance can be
 * closing already, with an unlock of its own.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AddMoneyServices, Reading } from '@/lib/addMoney/services'
import { START_WITHDRAWAL_CONFIRM } from '@/components/pocket/copy'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const CONFIRMED = 'Stellar testnet confirmed it.'
const STARTED = 'Withdrawal started.'

let host: HTMLDivElement
let act: typeof import('react').act
let leave = () => {}

/** What the balance reads instead of the starting wallet's own. */
let instead: Partial<Reading> | null = null
const listeners = new Set<() => void>()
const read = (reading: Partial<Reading> | null) =>
  act(async () => {
    instead = reading
    listeners.forEach((changed) => changed())
    await new Promise((done) => setTimeout(done, 100))
  })

beforeEach(() => {
  instead = null
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  leave()
  host.remove()
  sessionStorage.clear()
})

const until = (test: () => void) =>
  vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((done) => setTimeout(done, 20))
      })
      test()
    },
    { timeout: 4_000, interval: 5 }
  )
const note = () => sessionStorage.getItem('quilltip-balance-withdraw-sent')

/** Opens the sheet for an open balance; the answer opens it once more, as
 * after a reload that kept this tab's note. */
async function open() {
  vi.resetModules()
  history.replaceState(null, '', '/?connected')
  const react = await import('react')
  const { createRoot } = await import('react-dom/client')
  act = react.act
  const { emulatedServices } =
    await import('../../e2e/fixtures/add-money/emulated')
  const { StartWithdrawalFlow } =
    await import('@/components/pocket/money/StartWithdrawalFlow')
  const services: AddMoneyServices = {
    ...emulatedServices,
    useReading() {
      const reading = emulatedServices.useReading()
      const other = react.useSyncExternalStore(
        (changed) => {
          listeners.add(changed)
          return () => listeners.delete(changed)
        },
        () => instead
      )
      return reading && other ? { ...reading, ...other } : reading
    },
  }
  const show = async () => {
    const root = createRoot(host)
    leave = () => act(() => root.unmount())
    await act(async () =>
      root.render(
        react.createElement(StartWithdrawalFlow, { services, close: () => {} })
      )
    )
  }
  await show()
  return async () => {
    leave()
    await show()
  }
}

/** Starts the withdrawal, up to the network's confirmation, with the
 * balance read held back. */
async function start() {
  window.__chain.withhold = true
  const button = () =>
    [...host.querySelectorAll('button')].find(
      (b) =>
        b.textContent?.trim() === START_WITHDRAWAL_CONFIRM &&
        b.getAttribute('aria-busy') !== 'true'
    )
  await until(() => expect(button()).toBeDefined())
  await act(async () => button()!.click())
  await until(() => expect(host.textContent).toContain(CONFIRMED))
}

/** Another wallet of the same account, whose own withdrawal has unlocked. */
const other: Partial<Reading> = {
  address: 'GOTHER' + 'X'.repeat(46) + 'WXYZ',
  status: 'closing',
  withdrawUnlockLedger: 1,
}

for (const again of [false, true])
  it(`another wallet’s closing balance does not end it${again ? ', nor when the sheet is opened again' : ''}: Started waits for the wallet it came from`, async () => {
    const reopen = await open()
    await start()
    if (again) {
      await reopen()
      await until(() => expect(host.textContent).toContain(CONFIRMED))
    }
    const sent = note()
    expect(sent).not.toBeNull()

    for (const reading of [other, null]) {
      await read(reading)
      expect(host.textContent).toContain(CONFIRMED)
      expect(host.textContent).not.toContain(STARTED)
      expect(note()).toBe(sent)
    }

    await act(async () => window.__chain.release())
    await until(() => expect(host.textContent).toContain(STARTED))
    expect(host.textContent).toMatch(/Unlocks around/)
    expect(note()).toBeNull()

    // Once started, the other wallet's unlock is not this one's.
    await read(other)
    expect(host.textContent).toContain(CONFIRMED)
    expect(host.textContent).not.toContain(STARTED)
    expect(host.textContent).not.toMatch(/Unlock(s|ed)/)
  })
