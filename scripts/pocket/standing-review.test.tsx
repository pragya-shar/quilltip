// @vitest-environment happy-dom
/**
 * The review of a withdrawal stands while its request is built, with its
 * button busy: the same button, the same way out and the same rows before
 * and after, so nothing leaves the finger that is on its way. A screen
 * reader hears once that the wallet can be asked, and the focus stays where
 * it is. A request that cannot be built leaves no button that asks a wallet.
 * On the emulated wallet and Stellar testnet of the browser fixtures: no
 * network, no keys.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { START_WITHDRAWAL_CONFIRM } from '@/components/pocket/copy'
import type { StepFailure } from '@/lib/addMoney/services'
import { REQUEST_CANCELLED } from '@/lib/pocket/askNetwork'
import {
  GETTING_READY,
  SENT_WITHDRAWAL_KEY,
  STILL_GETTING_READY,
} from '@/lib/pocket/balanceWithdraw'
import { SENT_CLAIM_KEY } from '@/lib/pocket/claim'
import {
  act,
  buttons,
  click,
  log,
  mount,
  ready,
  run,
  tap,
  until,
  words,
  type Sheet,
} from '../add-money/one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
vi.mock('@/components/pocket/money/claim.css', () => ({}))

const ASKS =
  'Your wallet asks you to approve it on Stellar testnet. Quilltip never holds your wallet’s keys.'
const CHECKING = 'Checking your earnings.'

/** The requests that wait, each for the network's answer: built, or not. */
let waiting: ((failure?: StepFailure) => void)[] = []
beforeEach(() => {
  waiting = []
  instead = {}
})
async function built<T>(make: () => Promise<T>): Promise<T> {
  const failure = await new Promise<StepFailure | undefined>((answer) =>
    waiting.push(answer)
  )
  return failure ? fails(failure) : make()
}
/** From the flow's own copy of the module: it knows its errors by class. */
async function fails(failure: StepFailure): Promise<never> {
  const { StepError } = await import('@/lib/addMoney/services')
  throw new StepError(failure)
}
/** What the wallet and the network do instead, in each sheet. */
type Instead = { approve?: () => Promise<never>; poll?: () => Promise<never> }
let instead: Instead = {}
const answer = (failure?: StepFailure) =>
  act(async () => waiting.shift()!(failure))

type Case = Sheet & {
  waits: string
  says: string
  confirm: string
  /** The note this tab keeps of a request it sent: its key, and its kind. */
  sent: [string, string]
}
const WRITER = 'GABC' + 'X'.repeat(48) + 'WXYZ'
const claim = (loadingSaid = false): Case['element'] =>
  async function element(_, close) {
    const { createElement } = await import('react')
    const { ClaimFlow } = await import('@/components/pocket/money/ClaimFlow')
    const { claimFixture } = await import('../../e2e/fixtures/pocket/claim')
    const { fakePayments } = await import('@/lib/payments/fake')
    const emulated = claimFixture({
      address: WRITER,
      amount: '39000000',
      onIndexed() {},
      serverOn() {},
    })
    return createElement(ClaimFlow, {
      services: {
        ...emulated,
        prepareClaim: (owner) => built(() => emulated.prepareClaim(owner)),
        approve(prepared, address) {
          log.asked.push(prepared.requestId)
          return emulated.approve(prepared, address)
        },
        ...instead,
      },
      address: WRITER,
      who: 'here',
      linked: () => WRITER,
      earnings: fakePayments('ready').earnings,
      allowed: () => true,
      loadingSaid,
      close,
    })
  }

const CASES: Case[] = [
  {
    name: 'withdraw a balance',
    search: 'connected&closing',
    confirm: 'Withdraw 4 XLM',
    sent: [SENT_WITHDRAWAL_KEY, 'withdraw'],
    waits: GETTING_READY,
    says: ASKS,
    async element(services, close) {
      const { createElement } = await import('react')
      const { BalanceWithdrawFlow } =
        await import('@/components/pocket/money/BalanceWithdrawFlow')
      return createElement(BalanceWithdrawFlow, { services, close })
    },
  },
  {
    name: 'start a withdrawal',
    search: 'connected',
    confirm: START_WITHDRAWAL_CONFIRM,
    sent: [SENT_WITHDRAWAL_KEY, 'start'],
    waits: GETTING_READY,
    says: 'Nothing leaves your balance now. Your wallet asks you to approve the start on Stellar testnet and pays a network fee for it. Quilltip never holds your wallet’s keys.',
    async element(services, close) {
      const { createElement } = await import('react')
      const { StartWithdrawalFlow } =
        await import('@/components/pocket/money/StartWithdrawalFlow')
      return createElement(StartWithdrawalFlow, { services, close })
    },
  },
  {
    name: 'withdraw earnings',
    search: 'claim-connected',
    confirm: 'Withdraw',
    sent: [SENT_CLAIM_KEY, 'claim'],
    waits: CHECKING,
    says: ASKS,
    element: claim(),
  },
]

const one = (selector: string) => {
  const found = [...document.querySelectorAll<HTMLElement>(selector)]
  expect(found, `${selector}: ${words()}`).toHaveLength(1)
  return found[0]!
}
/** The button by its words, busy or not. */
const named = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent!.trim() === name
  )!
/** What a screen reader reads of an element. */
const heard = (element: Element) => {
  const copy = element.cloneNode(true) as Element
  copy.querySelectorAll('[aria-hidden="true"]').forEach((part) => part.remove())
  return copy.textContent!.trim()
}
/** Every live region, with its words, each time they change. */
function listen() {
  const said: string[][] = []
  const note = () => {
    const now = [
      ...document.querySelectorAll('[role="status"], [role="alert"]'),
    ].map(heard)
    if (now.join('|') !== said.at(-1)?.join('|')) said.push(now)
  }
  note()
  new MutationObserver(note).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })
  return said
}

const show = (sheet: Case) =>
  mount(sheet, (emulated) => ({
    prepare: (op, address) => built(() => emulated.prepare(op, address)),
    ...instead,
  }))
/** The sheet with its first request on the way. */
async function open(sheet: Case) {
  await show(sheet)
  await until(() => expect(waiting).toHaveLength(1))
}
const comesReady = (sheet: Case) =>
  until(() => expect(ready(sheet.confirm), words()).toBeDefined())

for (const sheet of CASES)
  describe(`${sheet.name}: the review while its request is built`, () => {
    it('stands with its button busy, and that button takes no press of any kind', async () => {
      await open(sheet)
      const asks = named(sheet.confirm)
      expect(asks.getAttribute('aria-busy')).toBe('true')
      expect(asks.getAttribute('aria-disabled')).toBe('true')
      expect(words()).toContain('Network feeChecking')
      expect(buttons()).toEqual([sheet.confirm, 'Not now'])
      // It keeps the focus of a reader who is on it already.
      asks.focus()
      expect(document.activeElement).toBe(asks)
      await tap(asks)
      await click(asks)
      await run(30)
      expect(named(sheet.confirm)).toBe(asks)
      expect(log.asked).toEqual([])
      expect(waiting).toHaveLength(1)
      expect(log.closed).toBe(0)
    })

    it('becomes ready in place: the same buttons and rows, and the focus where it was', async () => {
      for (const from of ['the way out', 'the busy button', 'nothing']) {
        await open(sheet)
        const parts = () => [
          named(sheet.confirm),
          named('Not now'),
          one('dl'),
          one('.qt-add__lead'),
          one('[role="status"]'),
        ]
        const before = parts()
        if (from !== 'nothing') before[from === 'the way out' ? 1 : 0]!.focus()
        const focus = document.activeElement
        await answer()
        await comesReady(sheet)
        parts().forEach((part, i) => expect(part, from).toBe(before[i]))
        expect(document.activeElement, from).toBe(focus)
        expect(document.querySelector('[tabindex="-1"]'), from).toBeNull()
        const { leave } = await import('../add-money/one-reader')
        leave()
        waiting = []
      }
    })

    it('a screen reader hears once that the wallet can be asked', async () => {
      await open(sheet)
      const said = listen()
      await answer()
      await comesReady(sheet)
      await run(50)
      expect(said).toEqual([[sheet.waits], [sheet.says]])
    })

    it('the way out works during the wait, and the answer that comes after it asks nothing', async () => {
      await open(sheet)
      await click(named('Not now'))
      expect(log.closed).toBe(1)
      await answer()
      await run(400)
      expect(log.asked).toEqual([])
    })

    it('a request that could not be built leaves “Try again”, which builds it again and asks no wallet', async () => {
      await open(sheet)
      const said = listen()
      await answer({
        kind: 'refused',
        message: 'Quilltip could not reach Stellar testnet.',
        unreached: true,
      })
      await until(() => expect(buttons()).toEqual(['Try again', 'Cancel']))
      expect(one('[role="alert"]').textContent).toContain('could not reach')
      await click(named('Try again'))
      await until(() => expect(waiting).toHaveLength(1))
      expect(named(sheet.confirm).getAttribute('aria-busy')).toBe('true')
      expect(buttons()).toEqual([sheet.confirm, 'Not now'])
      // The pressed button is gone: the focus goes to the review, once.
      const focus = document.activeElement!
      expect(focus.contains(named(sheet.confirm))).toBe(true)
      expect(focus).not.toBe(document.body)
      expect(log.asked).toEqual([])
      await answer()
      await comesReady(sheet)
      expect(document.activeElement).toBe(focus)
      expect(said.at(-1)).toEqual([sheet.says])
      expect(log.asked).toEqual([])
    })

    it('a request the reader did not approve: the review says so, and that line alone is read out', async () => {
      instead.approve = () => fails({ kind: 'cancelled' })
      await open(sheet)
      await answer()
      await comesReady(sheet)
      await click(named(sheet.confirm))
      await until(() => {
        expect(ready(sheet.confirm)).toBeDefined()
        expect(words()).toContain(REQUEST_CANCELLED)
      })
      expect(words()).toContain(sheet.says)
      expect(heard(one('[role="status"], [role="alert"]'))).toContain(
        REQUEST_CANCELLED
      )
    })

    it('a request this tab already sent is followed, and no review is drawn first', async () => {
      const [key, kind] = sheet.sent
      const { ADDRESS } = await import('../../e2e/fixtures/add-money/emulated')
      sessionStorage.setItem(
        key,
        JSON.stringify({
          kind,
          address: kind === 'claim' ? WRITER : ADDRESS,
          hash: 'tx-earlier',
          maxTime: Math.floor(Date.now() / 1000) + 300,
        })
      )
      instead.poll = () => new Promise(() => {})
      // Also what stood for one drawing only.
      const drawn: string[] = []
      new MutationObserver((records) => {
        for (const { addedNodes, removedNodes } of records)
          for (const node of [...addedNodes, ...removedNodes])
            if (node instanceof Element)
              for (const part of [node, ...node.querySelectorAll('*')])
                if (part.tagName === 'BUTTON') drawn.push(part.textContent!)
      }).observe(document.body, { subtree: true, childList: true })
      await show(sheet)
      await until(() =>
        expect(words()).toContain('Waiting for Stellar testnet to confirm.')
      )
      expect(drawn).toContain('Close')
      expect(drawn).not.toContain(sheet.confirm)
      expect(waiting).toHaveLength(0)
      expect(log.asked).toEqual([])
    })

    it('a refusal leaves no button that asks a wallet', async () => {
      await open(sheet)
      await answer({
        kind: 'refused',
        message: 'Withdrawing is paused.',
        retry: false,
      })
      await until(() => expect(buttons()).toEqual(['Close']))
      expect(named(sheet.confirm)).toBeUndefined()
      expect(log.asked).toEqual([])
    })
  })

it('withdraw earnings: what the sheet has just said is not read again, and the sentence after it is', async () => {
  const sheet = { ...CASES[2]!, element: claim(true) }
  await open(sheet)
  expect(words()).toContain(CHECKING)
  const said = listen()
  await answer()
  await comesReady(sheet)
  expect(said).toEqual([[''], [ASKS]])
})

it('withdraw a balance with nothing of the reader’s own: one short line until its own review', async () => {
  const sheet = {
    ...CASES[0]!,
    search: 'connected&closing&balance=5&gift=5',
    confirm: 'End the withdrawal',
  }
  await open(sheet)
  expect(one('[role="status"]').textContent!.trim()).toBe(GETTING_READY)
  expect(buttons()).toEqual([])
  await answer()
  await comesReady(sheet)
  expect(words()).toContain('Nothing of yours to withdraw.')
})

it('the sentence above the button keeps the room of the longest one it had', async () => {
  vi.resetModules()
  const { createElement, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { AskingLine } = await import('@/components/pocket/money/AskingLine')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const draw = (waits: string | null) =>
    act(async () =>
      root.render(createElement(AskingLine, { says: ASKS, waits }))
    )
  const room = () => host.querySelector('p')!.dataset.room
  // What the sheets say as they wait, also for long, fits in the room of the
  // sentence that follows it.
  for (const waits of [GETTING_READY, STILL_GETTING_READY]) {
    await draw(waits)
    expect(room()).toBe(ASKS)
  }
  const longer = `${ASKS} ${ASKS}`
  await draw(longer)
  expect(room()).toBe(longer)
  await draw(null)
  expect(host.textContent).toBe(ASKS)
  expect(room()).toBe(longer)
  act(() => root.unmount())
  host.remove()
})
