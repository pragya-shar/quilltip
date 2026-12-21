/**
 * The Add money sheet in a page of its own, for a test that needs the
 * sheet itself and not one of its parts. It runs on the emulated wallet
 * and Stellar testnet of the browser fixture
 * (e2e/fixtures/add-money/emulated): no network, no keys. The address
 * picks the starting state, as in the fixture (`connected`, `closing`).
 *
 * The fixture reads the address once, as it loads. So every sheet gets its
 * own copy of the modules, and the test reads the sheet's notes through
 * the copy returned here.
 */
import { vi } from 'vitest'
import type { AddMoneyServices } from '@/lib/addMoney/services'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

export type OpenSheet = {
  /** The fixture's services, before `over` changed any. */
  emulated: AddMoneyServices
  /** The sheet's text. */
  text(): string
  /** The button with exactly this name, or whose name matches, or null. */
  button(name: string | RegExp): HTMLButtonElement | null
  /** Waits for the button, then presses it as a keyboard does. */
  press(name: string | RegExp): Promise<void>
  /** Waits until `test` holds; throws with the sheet's text when it never
   * does. */
  until(test: () => boolean, what: string): Promise<void>
  /** Lets the page run for `ms`. */
  run(ms: number): Promise<void>
  /** The note of a confirmed deposit for the fixture's reader, or null. */
  addedNote(): { hash: string; amount: string; cents: number } | null
  /** Whether the sheet asked to be closed. */
  closed(): boolean
  /** Takes the sheet off the page. */
  leave(): void
}

/** How long a state may take: the fixture's steps take up to 0.5 s each. */
const WAIT_MS = 5_000

/**
 * Opens the sheet from the balance. `over` replaces some of the fixture's
 * services, for an answer the fixture has no switch for. `practice`: the
 * dollars the balance page states for the practice money in the balance.
 */
export async function openSheet(
  search: string,
  over: (emulated: AddMoneyServices) => Partial<AddMoneyServices> = () => ({}),
  practice?: string
): Promise<OpenSheet> {
  vi.resetModules()
  history.replaceState(null, '', `/?${search}`)
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { emulatedServices } =
    await import('../../e2e/fixtures/add-money/emulated')
  const { AddMoneyFlow } =
    await import('@/components/pocket/money/AddMoneyFlow')
  const notes = await import('@/lib/pocket/addedDeposit')
  const services = { ...emulatedServices, ...over(emulatedServices) }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let closed = false
  await act(async () => {
    root.render(
      createElement(AddMoneyFlow, {
        services,
        need: null,
        practice,
        close: () => {
          closed = true
        },
      })
    )
  })
  const run = (ms: number) =>
    act(async () => {
      await new Promise((done) => setTimeout(done, ms))
    })
  const text = () => host.textContent ?? ''
  const button = (name: string | RegExp) =>
    [...host.querySelectorAll('button')].find((b) => {
      const said = (b.textContent ?? '').trim()
      return typeof name === 'string' ? said === name : name.test(said)
    }) ?? null
  const until = async (test: () => boolean, what: string) => {
    const end = Date.now() + WAIT_MS
    while (!test()) {
      if (Date.now() > end)
        throw new Error(`Never ${what}. The sheet says: ${text()}`)
      await run(20)
    }
  }
  return {
    emulated: emulatedServices,
    text,
    button,
    until,
    run,
    async press(name) {
      await until(() => button(name) !== null, `showed the button "${name}"`)
      // A click with no pointer: the sheet's double-tap guard holds only
      // pointer clicks.
      await act(async () => {
        button(name)!.click()
      })
    },
    addedNote: () => notes.peekAddedDeposit('reader', Date.now()),
    closed: () => closed,
    leave() {
      act(() => root.unmount())
      host.remove()
    },
  }
}
