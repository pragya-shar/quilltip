// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import type {
  AddMoneyServices,
  DeviceKey,
  StepFailure,
} from '@/lib/addMoney/services'
import type { WhichDevice } from '@/lib/addMoney/turnOffWords'
import {
  act,
  again,
  button,
  buttons,
  changeUnseen,
  log,
  oneReaderCases,
  open,
  press,
  read,
  reader,
  run,
  signOut,
  toReview,
  until,
  words,
  type Sheet,
} from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const FEE_KNOWN = 'paid by your wallet'
const sheetFor = (device: WhichDevice, keyId: number): Sheet => ({
  name: 'turn off quick tips',
  search: 'connected&device=ready&other-key',
  confirm: 'Turn off quick tips',
  known: FEE_KNOWN,
  ends: true,
  confirmed: 'Quick tips are off for this device.',
  async element(services, close) {
    const { createElement } = await import('react')
    const { TurnOffFlow } =
      await import('@/components/pocket/money/TurnOffFlow')
    return createElement(TurnOffFlow, { services, keyId, device, close })
  },
})
const sheet = sheetFor('this', 0)
/** A lost phone's row, on another device. */
const lost = sheetFor('that', 1)

oneReaderCases(sheet)

describe('turn off quick tips', () => {
  it('stops the key of the wallet it was opened for', async () => {
    await open(sheet)
    const { address } = await reader()
    await press(sheet.confirm)
    await until(() => expect(log.asked).toEqual(['request 1']))
    expect(log.stopped[0]).toEqual([0, address])
    expect(log.stopped.every(([, of]) => of === address)).toBe(true)
  })

  // Quilltip is told on the press itself, before the wallet is asked.
  for (const reopened of [false, true])
    it(`signed out while Quilltip is told${reopened ? ', in the sheet opened again' : ''}: no word of what was sent`, async () => {
      const told: (() => void)[] = []
      await open(sheet, () => ({
        async stopKey(keyId, address) {
          log.stopped.push([keyId, address])
          await new Promise<void>((done) => told.push(done))
        },
      }))
      await press(sheet.confirm)
      expect(log.stopped).toHaveLength(1)
      if (reopened) {
        await again()
        await toReview(sheet)
      }
      await signOut()
      await act(async () => told.forEach((done) => done()))
      await signOut()
      expect(log.asked).toEqual([])
      expect(log.sent).toEqual([])
    })

  it('ends when the server has another wallet linked: no wallet is asked', async () => {
    await open(sheet, () => ({
      async stopKey() {
        const { ReaderChanged } = await import('@/lib/addMoney/requestReader')
        throw new ReaderChanged()
      },
    }))
    await press(sheet.confirm)
    await until(() => expect(log.closed).toBe(1))
    expect(log.asked).toEqual([])
    expect(log.sent).toEqual([])
  })
})

// The network's part can fail, take long or cost too much. Quilltip's own
// stop is free and comes first, so none of that may hold it back.
describe('turn off quick tips, whatever the network answers', () => {
  const HIGH: StepFailure = {
    kind: 'fee-too-high',
    feeStroops: '75123456',
    ceilingStroops: '10000000',
  }
  const UNREACHED: StepFailure = {
    kind: 'refused',
    message: 'Quilltip could not reach Stellar testnet.',
    unreached: true,
  }
  const REFUSED: StepFailure = {
    kind: 'refused',
    message: 'Stellar testnet would refuse this request.',
  }
  /** The error as the sheet's own copy of the module knows it. */
  const failing = async (why: StepFailure): Promise<never> => {
    const { StepError } = await import('@/lib/addMoney/services')
    throw new StepError(why)
  }
  /** The sheet with its press, before any fee is known. */
  const early = (of: Sheet): Sheet => ({ ...of, known: undefined })
  const off = (device: WhichDevice) =>
    `Quick tips are off for ${device} device in Quilltip.`
  const GAP =
    'Until your wallet confirms, the approval still exists on Stellar testnet with what is left of its limit'
  /** Services whose requests are answered in turn by `answers`. */
  const answered =
    (...answers: (StepFailure | 'ready' | 'silent')[]) =>
    (emulated: AddMoneyServices): Partial<AddMoneyServices> => ({
      async prepare(op, address) {
        log.prepared.push(address)
        const next = answers.shift() ?? 'ready'
        if (next === 'silent') return new Promise(() => {})
        if (next !== 'ready') return failing(next)
        const prepared = await emulated.prepare(op, address)
        return { ...prepared, requestId: `request ${log.prepared.length}` }
      },
    })

  for (const [device, of, keyId] of [
    ['this', sheet, 0],
    ['that', lost, 1],
  ] as const) {
    const says: [string, StepFailure, string][] = [
      [
        'the fee is over the limit',
        HIGH,
        `${off(device)} Stellar testnet has not recorded it yet, because the fee is 7.52 XLM right now, far above normal. Try again later.`,
      ],
      [
        'Stellar testnet cannot be reached',
        UNREACHED,
        `${off(device)} Stellar testnet has not recorded it yet, because Quilltip could not reach it. Try again later.`,
      ],
      [
        'Stellar testnet refuses the request',
        REFUSED,
        `${off(device)} Stellar testnet has not recorded it yet. Try again later.`,
      ],
    ]
    for (const [what, why, sentence] of says)
      it(`${device} device, ${what}: nothing stops on opening, and one press turns it off in Quilltip and says why it is not recorded`, async () => {
        await open(early(of), answered(why))
        const { address } = await reader()
        await until(() =>
          expect(words()).toContain(
            'Stellar testnet cannot record it right now.'
          )
        )
        expect(words()).toContain(
          why === HIGH ? 'Too high right now' : 'Not known right now'
        )
        expect(words()).not.toMatch(/Then your wallet|so finish confirming/)
        expect(log.stopped).toEqual([])
        await press(of.confirm)
        await until(() => expect(words()).toContain(sentence))
        expect(log.stopped).toEqual([[keyId, address]])
        expect(words()).toContain(`${GAP}.`)
        // Not a word that reads as if nothing was turned off, and no fee
        // to agree to.
        expect(words()).not.toMatch(
          /Nothing was|No money|nothing changed|Network fee/
        )
        expect(buttons()).toEqual(['Done', 'Try again'])
        expect(log.asked).toEqual([])
      })
  }

  it('Try again later: the request is built again, nothing is stopped twice, and the wallet records it', async () => {
    await open(early(lost), answered(HIGH, HIGH, 'ready'))
    await until(() => expect(words()).toContain('Too high right now'))
    await press(lost.confirm)
    await press('Try again')
    // Refused again: the same words, and it stays off.
    await until(() => expect(log.prepared).toHaveLength(2))
    await until(() => expect(words()).toContain('the fee is 7.52 XLM'))
    await press('Try again')
    await until(() => expect(words()).toContain(FEE_KNOWN))
    expect(words()).toContain(off('that'))
    expect(log.asked).toEqual([])
    await press('Confirm in wallet')
    await until(() => expect(log.sent).toEqual(['request 3']))
    await until(() =>
      expect(words()).toContain('Quick tips are off for that device.')
    )
    expect(log.stopped).toHaveLength(1)
  })

  it('a node that never answers: the press is there, it turns quick tips off, and no wallet is asked', async () => {
    await open(early(lost), answered('silent'))
    expect(words()).toContain('Checking')
    await press(lost.confirm)
    await until(() => expect(words()).toContain(off('that')))
    expect(log.stopped).toHaveLength(1)
    await run(300)
    expect(button('Confirm in wallet')!.getAttribute('aria-disabled')).toBe(
      'true'
    )
    await press('Confirm in wallet')
    expect(log.asked).toEqual([])
    await press('Done')
    expect(log.closed).toBe(1)
  })

  for (const first of ['stop', 'fee'] as const)
    it(`a press before the fee is known, the ${first} answered first: no wallet is asked until the fee shows and the next press`, async () => {
      const answer = { stop: () => {}, fee: () => {} }
      const held = (what: 'stop' | 'fee') =>
        new Promise<void>((go) => (answer[what] = go))
      await open(early(lost), (emulated) => ({
        async prepare(op, address) {
          await held('fee')
          return { ...(await emulated.prepare(op, address)), requestId: 'late' }
        },
        async stopKey(keyId, address) {
          log.stopped.push([keyId, address])
          await held('stop')
        },
      }))
      await press(lost.confirm)
      if (first === 'fee') {
        await act(async () => answer.fee())
        await until(() => expect(words()).toContain(FEE_KNOWN))
        expect(words()).not.toContain('are off')
      }
      await act(async () => answer.stop())
      await until(() => expect(words()).toContain(off('that')))
      await act(async () => answer.fee())
      await until(() => expect(words()).toContain(FEE_KNOWN))
      await run(50)
      expect(log.asked).toEqual([])
      await press('Confirm in wallet')
      await until(() => expect(log.asked).toEqual(['late']))
      expect(log.stopped).toHaveLength(1)
    })

  // A lost phone that is still on is never said to be off.
  for (const [what, why, sentence] of [
    [
      'Quilltip refuses the stop',
      { kind: 'refused', message: 'No.' } satisfies StepFailure,
      'Quick tips are still on for that device. Quilltip could not turn them off right now, and Stellar testnet has not recorded it either.',
    ],
    [
      'the stop has no answer',
      UNREACHED,
      'Quilltip got no answer, so quick tips may still be on for that device. Try again.',
    ],
  ] as const)
    it(`${what} and the fee is over the limit: it says so, and Try again stops it first`, async () => {
      let refuses = true
      await open(early(lost), (emulated) => ({
        ...answered(HIGH, HIGH)(emulated),
        async stopKey(keyId, address) {
          log.stopped.push([keyId, address])
          if (refuses) await failing(why)
        },
      }))
      await until(() => expect(words()).toContain('Too high right now'))
      await press(lost.confirm)
      await until(() => expect(words()).toContain(sentence))
      expect(words()).not.toContain('are off')
      expect(buttons()).toEqual(['Try again', 'Not now'])
      refuses = false
      await press('Try again')
      await until(() => expect(words()).toContain(off('that')))
      expect(log.stopped).toHaveLength(2)
      expect(log.asked).toEqual([])
      // The same press asks the network again.
      expect(log.prepared).toHaveLength(2)
      await until(() => expect(words()).toContain('the fee is 7.52 XLM'))
    })

  it('a stop with no answer yet, then offline: not said to be off, no wallet is asked, and a second press sends nothing more', async () => {
    let lose = () => {}
    await open(early(lost), () => ({
      async prepare() {
        await new Promise<void>((done) => (lose = done))
        return failing({ kind: 'offline' })
      },
      async stopKey(keyId, address) {
        log.stopped.push([keyId, address])
        await new Promise(() => {})
      },
    }))
    await press(lost.confirm)
    await press(lost.confirm)
    await act(async () => lose())
    await run(100)
    // It is sent once the connection is back: never said not to be.
    expect(words()).not.toMatch(/are off|Nothing was sent/)
    expect(button(lost.confirm)!.getAttribute('aria-disabled')).toBe('true')
    expect(log.stopped).toHaveLength(1)
    expect(log.asked).toEqual([])
  })

  for (const shown of [true, false])
    it(`another reader at the press, with no request to compare${shown ? '' : ', that no render has shown'}: nothing is stopped`, async () => {
      await open(early(lost), answered(HIGH))
      await until(() => expect(words()).toContain('Too high right now'))
      const { address } = await reader()
      if (shown) await read({ userId: 'another' })
      else {
        changeUnseen({ userId: 'another', address })
        await press(lost.confirm)
      }
      await until(() => expect(log.closed).toBe(1))
      expect(log.stopped).toEqual([])
      expect(log.asked).toEqual([])
    })

  it('offline before the press: it says so, and nothing is said to be off', async () => {
    await open(
      { ...early(lost), confirm: 'Try again' },
      answered({ kind: 'offline' }, 'ready')
    )
    expect(words()).toContain('You are offline.')
    expect(log.stopped).toEqual([])
    await press('Try again')
    await toReview(lost)
    expect(log.stopped).toEqual([])
  })

  const keys = async (over: (key: DeviceKey) => Partial<DeviceKey>) => {
    const { readingNow } = await import('../../e2e/fixtures/add-money/emulated')
    return readingNow().keys.map((k) => ({ ...k, ...over(k) }))
  }
  /** Opened again with the balance's list as `over` changes it. */
  const openedWith = async (
    of: Sheet,
    over: (key: DeviceKey) => Partial<DeviceKey>,
    answers: ReturnType<typeof answered>
  ) => {
    await open(early(of), answers)
    await read({ keys: await keys(over) })
    log.prepared.length = 0
    await again()
  }

  it('off in Quilltip already: it opens on that, stops nothing, and the wallet can record it', async () => {
    await openedWith(
      lost,
      (k) => ({ revoked: k.keyId === 1 }),
      answered('ready', HIGH, 'ready')
    )
    await until(() => expect(words()).toContain('the fee is 7.52 XLM'))
    expect(words()).toContain(off('that'))
    expect(button(lost.confirm)).toBeUndefined()
    await press('Try again')
    await until(() => expect(words()).toContain(FEE_KNOWN))
    await press('Confirm in wallet')
    await until(() => expect(log.sent).toHaveLength(1))
    expect(log.stopped).toEqual([])
  })

  it('off already, with another approval of this device still on: the press stops both', async () => {
    await openedWith(
      sheet,
      (k) => ({ here: true, revoked: k.keyId === 0 }),
      answered()
    )
    await toReview(sheet)
    expect(words()).not.toContain('are off')
    await press(sheet.confirm)
    await until(() => expect(log.stopped.map(([id]) => id)).toEqual([0, 1]))
  })

  it('a wallet that asks for another device names that device throughout', async () => {
    const said: string[] = []
    await open(lost)
    said.push(words())
    window.__wallet.next = 'decline'
    await press(lost.confirm)
    await until(() => expect(words()).toContain('Approve in your wallet.'))
    said.push(words())
    await until(() =>
      expect(words()).toContain('Your wallet has not confirmed')
    )
    said.push(words())
    await press('Confirm in wallet')
    await until(() => expect(buttons()).toEqual(['Done']))
    said.push(words())
    for (const text of said) expect(text).not.toContain('this device')
    expect(said.at(-1)).toContain('Quick tips are off for that device.')
  })
})
