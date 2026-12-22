// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import {
  act,
  again,
  log,
  oneReaderCases,
  open,
  press,
  read,
  run,
  signOut,
  toReview,
  until,
  type Sheet,
} from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const sheet: Sheet = {
  name: 'add money',
  search: 'connected',
  first: 'Review $10',
  confirm: 'Add $10',
  async element(services, close) {
    const { createElement } = await import('react')
    const { AddMoneyFlow } =
      await import('@/components/pocket/money/AddMoneyFlow')
    return createElement(AddMoneyFlow, { services, need: null, close })
  },
}

oneReaderCases(sheet)

for (const answered of [false, true])
  it(`two deposits sent, the first ${answered ? 'answered' : 'not answered either'}, then signed out in the sheet opened again: no word of what was sent`, async () => {
    const answers: ((answer: 'SUCCESS') => void)[] = []
    await open(sheet, () => ({
      poll: () => new Promise((answer) => answers.push(answer)),
    }))
    for (const sent of [1, 2]) {
      await press(sheet.confirm)
      await until(() => expect(answers).toHaveLength(sent))
      if (sent === 2 && answered) await act(async () => answers[0]!('SUCCESS'))
      await again()
      await toReview(sheet)
    }
    await signOut()
    expect(log.sent).toHaveLength(2)
    await act(async () => answers.forEach((answer) => answer('SUCCESS')))
    await signOut()
  })

const LINKED = 'GABC' + 'X'.repeat(48) + 'WXYZ'

/** The wallet's confirmation, for a reader with no linked wallet yet; every
 * answer waits in `waiting`. */
async function toConfirmation() {
  const waiting: ((address: string) => void)[] = []
  const stops: (AbortSignal | undefined)[] = []
  const wallet = /Albedo/
  await open(
    { ...sheet, search: 'linked=no', first: undefined, confirm: wallet },
    () => ({
      link: (stop) =>
        new Promise((answer) => {
          stops.push(stop)
          waiting.push(answer)
        }),
    })
  )
  const confirm = async () => {
    // Past the time in which a second press counts as the first one.
    await run(1_000)
    await press(wallet)
    await press('Confirm wallet')
  }
  await confirm()
  await until(() => expect(waiting).toHaveLength(1))
  return { waiting, stops, confirm }
}

it('a wallet confirmation answered after another reader signed in: their own confirmation goes on', async () => {
  const { waiting, stops, confirm } = await toConfirmation()
  await read({ userId: 'another', address: null })
  await confirm()
  await until(() => expect(waiting).toHaveLength(2))
  const before = document.body.innerHTML
  waiting[0]!(LINKED)
  await run(50)
  expect(document.body.innerHTML).toBe(before)
  expect(stops.map((stop) => stop?.aborted)).toEqual([true, false])
})

it('a wallet confirmation answered after the same reader went back and confirms again: linked, and it says so', async () => {
  const { waiting, confirm } = await toConfirmation()
  await press('Cancel')
  await confirm()
  await until(() => expect(waiting).toHaveLength(2))
  // As the backend's client: the account reads the wallet, then the answer.
  await read({ address: LINKED })
  waiting[0]!(LINKED)
  await until(() =>
    expect(document.body.textContent).toContain(
      'Its confirmation reached Quilltip before you pressed Cancel.'
    )
  )
})
