// @vitest-environment happy-dom
/**
 * The review's buttons say what the reader agrees to, and each press
 * carries what its button said: only "… and cancel the withdrawal" agrees
 * to cancel one. "Keep the withdrawal" asks no wallet, and neither does
 * "Withdraw first", which goes to the withdrawal when it can be made now.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AddMoneyServices } from '@/lib/addMoney/services'
import {
  ReviewStep,
  type ReviewPress,
} from '@/components/pocket/money/ReviewStep'
import { MAX_TIME_MARGIN_MS, STALE_MS } from '@/lib/addMoney/freshness'
import { WITHDRAWAL_UNDER_WAY, withdrawalReadyLine } from '@/lib/addMoney/words'
import { openSheet, type OpenSheet } from './sheet'

const READY = withdrawalReadyLine(3, false)
const READY_PRACTICE_STAYS = withdrawalReadyLine(3, true)
const UNDER_WAY =
  'A withdrawal of your balance is under way. Adding money cancels it, and your balance stays here.'

// The fixture's wallet and network take up to 0.5 s a step.
vi.setConfig({ testTimeout: 20_000 })

declare const window: Window & {
  __wallet: {
    next: string
    answerConnect: (how: 'connect') => void
    log: { signed: string[]; sent: string[] }
  }
  __chain: { startedUnseen: boolean }
}

let root: Root | null = null
let host: HTMLDivElement | null = null
let sheet: OpenSheet | null = null

afterEach(() => {
  if (root) act(() => root!.unmount())
  host?.remove()
  root = null
  host = null
  sheet?.leave()
  sheet = null
  sessionStorage.clear()
})

/** The review alone, with every press noted. `ready`: the withdrawal can be
 * made now. */
function review(
  cancelsWithdrawal: boolean,
  ready = false,
  practiceStays = false
) {
  const presses: ReviewPress[] = []
  const notNow = vi.fn()
  const withdrawFirst = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() =>
    root!.render(
      createElement(ReviewStep, {
        title: 'Add $10.00 to your balance.',
        stepLabel: null,
        rows: [],
        choice: 'none',
        withQuickTips: false,
        consent: null,
        cancelsWithdrawal,
        onWithdrawFirst: ready ? withdrawFirst : null,
        practiceStays,
        primary: 'Add $10',
        asks: 'review|$10',
        againLabel: 'Also set up quick tips',
        busy: false,
        onPrimary: (press) => presses.push(press),
        onChoice: () => {},
        onNotNow: notNow,
      })
    )
  )
  const names = () =>
    [...host!.querySelectorAll('button')].map((b) =>
      (b.textContent ?? '').trim()
    )
  const press = (name: string) =>
    act(() =>
      [...host!.querySelectorAll('button')]
        .find((b) => (b.textContent ?? '').trim() === name)!
        .click()
    )
  const said = () => host!.textContent ?? ''
  return { presses, notNow, withdrawFirst, names, press, said }
}

describe('the review’s buttons', () => {
  it('with no withdrawal under way, the one button that adds money agrees to cancel nothing', () => {
    const r = review(false)
    expect(r.names()).toEqual(['Add $10', 'Not now'])
    r.press('Add $10')
    expect(r.presses).toEqual([{ cancelsWithdrawal: false }])
  })

  it('with a withdrawal under way, the only button that adds money says it cancels the withdrawal, and its press agrees to that', () => {
    const r = review(true)
    expect(r.names()).toEqual([
      'Keep the withdrawal',
      'Add $10 and cancel the withdrawal',
    ])
    expect(r.said()).toContain(UNDER_WAY)
    expect(r.said()).not.toContain('can now be withdrawn')
    r.press('Add $10 and cancel the withdrawal')
    expect(r.presses).toEqual([{ cancelsWithdrawal: true }])
    expect(r.notNow).not.toHaveBeenCalled()
  })

  it('with a withdrawal that can be made now, that comes first, and adding money still says it cancels it and agrees to that', () => {
    const r = review(true, true)
    expect(r.said()).toContain(READY)
    expect(r.said()).not.toContain('under way')
    expect(r.names()).toEqual([
      'Withdraw first',
      'Add $10 and cancel the withdrawal',
    ])
    expect(
      [...host!.querySelectorAll('button')].map((b) => b.dataset.variant)
    ).toEqual(['primary', 'secondary'])
    r.press('Withdraw first')
    expect(r.withdrawFirst).toHaveBeenCalledTimes(1)
    expect(r.presses).toEqual([])
    expect(r.notNow).not.toHaveBeenCalled()
    r.press('Add $10 and cancel the withdrawal')
    expect(r.presses).toEqual([{ cancelsWithdrawal: true }])
  })

  it('with practice money in the balance, only the money the reader added is said to be withdrawn', () => {
    const r = review(true, true, true)
    expect(r.said()).toContain(READY_PRACTICE_STAYS)
    expect(r.said()).not.toContain('Your balance can now be withdrawn')
    expect(r.names()[0]).toBe('Withdraw first')
  })

  it('with a withdrawal under way, “Keep the withdrawal” agrees to nothing', () => {
    const r = review(true)
    r.press('Keep the withdrawal')
    expect(r.presses).toEqual([])
    expect(r.notNow).toHaveBeenCalledTimes(1)
  })
})

describe('the sheet with its own review, while a withdrawal is under way', () => {
  type Consent = Parameters<AddMoneyServices['approve']>[2]
  let consents: Consent[] = []
  const noted = (emulated: AddMoneyServices): Partial<AddMoneyServices> => ({
    approve: (prepared, address, consent) => {
      consents.push(consent)
      return emulated.approve(prepared, address, consent)
    },
  })
  afterEach(() => {
    consents = []
  })

  it('sends the deposit with the reader’s consent when “… and cancel the withdrawal” is pressed', async () => {
    sheet = await openSheet('closing&unlock=later&connected', noted)
    await sheet.press('Review $10')
    await sheet.press('Add $10 and cancel the withdrawal')
    await sheet.until(
      () => sheet!.text().includes('Added $10.00.'),
      'said the money was added'
    )
    expect(consents).toEqual([{ cancelsWithdrawal: true }])
    expect(window.__wallet.log.sent).toEqual(['deposit'])
  })

  it('asks no wallet and sends nothing when “Keep the withdrawal” is pressed', async () => {
    sheet = await openSheet('closing&unlock=later&connected', noted)
    await sheet.press('Review $10')
    await sheet.press('Keep the withdrawal')
    await sheet.until(() => sheet!.closed(), 'closed')
    await sheet.run(700)
    expect(consents).toEqual([])
    expect(window.__wallet.log.signed).toEqual([])
    expect(window.__wallet.log.sent).toEqual([])
  })

  it('names the withdrawal on a review whose request the network showed a wait for, though the balance read shows none', async () => {
    sheet = await openSheet('connected', noted)
    window.__chain.startedUnseen = true
    await sheet.press('Review $10')
    await sheet.until(
      () => sheet!.button('Add $10 and cancel the withdrawal') !== null,
      'offered the button that cancels the withdrawal'
    )
    expect(sheet.button('Add $10')).toBeNull()
    expect(sheet.button('Keep the withdrawal')).not.toBeNull()
  })

  it('prepares a money-only request again, once, when a withdrawal starts while its review is open', async () => {
    const waits: (number | null | undefined)[] = []
    sheet = await openSheet('connected', (emulated) => ({
      ...noted(emulated),
      prepare: async (op, address) => {
        const prepared = await emulated.prepare(op, address)
        waits.push(prepared.funding?.unlockLedger)
        return prepared
      },
    }))
    await sheet.press('Review $10')
    await sheet.until(
      () => sheet!.button('Add $10') !== null,
      'offered the button of a review with no withdrawal'
    )
    expect(waits).toEqual([null])
    window.__chain.startedElsewhere()
    await sheet.until(() => waits.length === 2, 'prepared the request again')
    // The button that cancels the withdrawal names the wait of the request
    // it signs, not the one built when there was none.
    expect(waits[1]).toEqual(expect.any(Number))
    await sheet.press('Add $10 and cancel the withdrawal')
    await sheet.until(
      () => sheet!.text().includes('Added $10.00.'),
      'said the money was added'
    )
    expect(waits).toHaveLength(2)
    expect(consents).toEqual([{ cancelsWithdrawal: true }])
    expect(window.__wallet.log.sent).toEqual(['deposit'])
  })
})

describe('the sheet with its own review, once the withdrawal can be made', () => {
  type Consent = Parameters<AddMoneyServices['approve']>[2]
  let consents: Consent[] = []
  const noted = (emulated: AddMoneyServices): Partial<AddMoneyServices> => ({
    approve: (prepared, address, consent) => {
      consents.push(consent)
      return emulated.approve(prepared, address, consent)
    },
  })
  /** The fixture's preparation, with its answer changed. */
  const prepared =
    (
      change: (
        p: Awaited<ReturnType<AddMoneyServices['prepare']>>
      ) => Awaited<ReturnType<AddMoneyServices['prepare']>>
    ) =>
    (emulated: AddMoneyServices): Partial<AddMoneyServices> => ({
      ...noted(emulated),
      prepare: async (op, address) =>
        change(await emulated.prepare(op, address)),
    })
  /** The sheets the shell was asked to open, by the sheet's own copy. */
  const opened = async () => {
    const { sheetStack } = await import('@/shell/sheetStack')
    return sheetStack.get().map(({ id, open, props }) => ({ id, open, props }))
  }
  const underWay = (s: OpenSheet) => {
    expect(s.text()).toContain(UNDER_WAY)
    expect(s.text()).not.toContain('can now be withdrawn')
    expect(s.button('Withdraw first')).toBeNull()
    expect(s.button('Keep the withdrawal')).not.toBeNull()
    expect(s.button('Add $10 and cancel the withdrawal')).not.toBeNull()
  }
  const reviewed = (s: OpenSheet) =>
    s.until(
      () => s.button('Add $10 and cancel the withdrawal') !== null,
      'showed the review'
    )
  afterEach(() => {
    consents = []
  })

  it('“Withdraw first” closes this sheet and opens the withdrawal, with nothing agreed to, asked or sent', async () => {
    sheet = await openSheet('closing&connected', noted)
    // Before the amount nothing has been read for a request: nothing is
    // said of the unlock.
    await sheet.until(() => sheet!.button('Review $10') !== null, 'offered')
    expect(sheet.text()).toContain(WITHDRAWAL_UNDER_WAY)
    expect(sheet.text()).not.toContain('can now be withdrawn')
    await sheet.press('Review $10')
    await reviewed(sheet)
    expect(sheet.text()).toContain(READY)
    expect(sheet.button('Keep the withdrawal')).toBeNull()
    expect(await opened()).toEqual([])
    await sheet.press('Withdraw first')
    await sheet.until(() => sheet!.closed(), 'closed')
    // The step that makes the withdrawal, not the one that starts one, and
    // told that it opens in this sheet's place.
    expect(await opened()).toEqual([
      { id: 'balance-withdraw', open: true, props: { inPlace: true } },
    ])
    await sheet.run(700)
    expect(consents).toEqual([])
    expect(window.__wallet.log.signed).toEqual([])
    expect(window.__wallet.log.sent).toEqual([])
  })

  it('with practice money in the balance, says that the money the reader added can be withdrawn', async () => {
    sheet = await openSheet('closing&connected&gift=1', noted)
    await sheet.press('Review $10')
    await reviewed(sheet)
    expect(sheet.text()).toContain(READY_PRACTICE_STAYS)
    expect(sheet.text()).not.toContain('Your balance can now be withdrawn')
    expect(sheet.button('Withdraw first')).not.toBeNull()
  })

  it('hands the practice money on in the dollars the balance page stated, never shown in this sheet', async () => {
    sheet = await openSheet('closing&connected&gift=1', noted, '$0.12')
    await sheet.press('Review $10')
    await reviewed(sheet)
    expect(sheet.text()).not.toContain('$0.12')
    await sheet.press('Withdraw first')
    await sheet.until(() => sheet!.closed(), 'closed')
    expect(await opened()).toEqual([
      {
        id: 'balance-withdraw',
        open: true,
        props: { inPlace: true, practice: '$0.12' },
      },
    ])
  })

  it('adding money still needs the press that names the withdrawal, and then goes through', async () => {
    sheet = await openSheet('closing&connected', noted)
    await sheet.press('Review $10')
    await sheet.press('Add $10 and cancel the withdrawal')
    await sheet.until(
      () => sheet!.text().includes('Added $10.00.'),
      'said the money was added'
    )
    expect(consents).toEqual([{ cancelsWithdrawal: true }])
    expect(window.__wallet.log.sent).toEqual(['deposit'])
    expect(await opened()).toEqual([])
  })

  it('says nothing of the unlock when the request has no record of the network’s read, though the balance reads unlocked', async () => {
    sheet = await openSheet(
      'closing&connected',
      prepared(({ funding: _, ...rest }) => rest)
    )
    await sheet.press('Review $10')
    await reviewed(sheet)
    underWay(sheet)
  })

  it('says nothing of the unlock when the network shows the wait running, though the balance reads unlocked', async () => {
    sheet = await openSheet(
      'closing&connected',
      prepared((p) => ({
        ...p,
        funding: {
          simulationLedger: p.funding!.simulationLedger,
          unlockLedger: p.funding!.simulationLedger + 1,
        },
      }))
    )
    await sheet.press('Review $10')
    await reviewed(sheet)
    underWay(sheet)
  })

  it('stops saying it, by itself, once the read behind it is old', async () => {
    // Two seconds or so before the request would be built again.
    sheet = await openSheet(
      'closing&connected',
      prepared((p) => ({ ...p, maxTime: Math.ceil(Date.now() / 1000) + 32 }))
    )
    await sheet.press('Review $10')
    await reviewed(sheet)
    expect(sheet.text()).toContain(READY)
    expect(sheet.button('Withdraw first')).not.toBeNull()
    await sheet.until(
      () => sheet!.button('Keep the withdrawal') !== null,
      'dropped the offer'
    )
    underWay(sheet)
    expect(consents).toEqual([])
  })

  /** A sheet whose clock stands 1 ms before the read behind the review is
   * old, for a moment: its timer has then fired early by that clock. */
  const earlyClock = (heldMs: number) => {
    const maxTime = Math.ceil(Date.now() / 1000) + 32
    const old = maxTime * 1000 - MAX_TIME_MARGIN_MS + 1
    const early = { read: 0 }
    const over = (emulated: AddMoneyServices): Partial<AddMoneyServices> => ({
      ...prepared((p) => ({ ...p, maxTime }))(emulated),
      now: () => {
        const now = Date.now()
        if (now < old || now >= old + heldMs) return now
        early.read++
        return old - 1
      },
    })
    return { early, over }
  }

  it('stops saying it also when its timer fires a moment early', async () => {
    const { early, over } = earlyClock(50)
    sheet = await openSheet('closing&connected', over)
    await sheet.press('Review $10')
    await reviewed(sheet)
    expect(sheet.button('Withdraw first')).not.toBeNull()
    await sheet.until(
      () => sheet!.button('Keep the withdrawal') !== null,
      'dropped the offer'
    )
    expect(early.read).toBeGreaterThan(0)
    underWay(sheet)
  })

  it('asks no wallet for a review whose read is old, and shows a new one', async () => {
    // The request's own time bound is the first one's only, so the second
    // review is recent.
    const maxTime = Math.ceil(Date.now() / 1000) + 32
    let requests = 0
    sheet = await openSheet(
      'closing&connected',
      prepared((p) => (++requests === 1 ? { ...p, maxTime } : p))
    )
    await sheet.press('Review $10')
    await reviewed(sheet)
    await sheet.until(
      () => Date.now() > maxTime * 1000 - MAX_TIME_MARGIN_MS,
      'grew old'
    )
    await sheet.press('Add $10 and cancel the withdrawal')
    await sheet.until(() => requests === 2, 'prepared the request again')
    await reviewed(sheet)
    await sheet.run(700)
    expect(consents).toEqual([])
    expect(window.__wallet.log.signed).toEqual([])
    expect(window.__wallet.log.sent).toEqual([])
  })

  /** The reader agrees to the review and picks the wallet in this browser,
   * which has not answered yet. `later` moves the sheet's clock on. */
  const picked = async () => {
    let requests = 0
    let moved = 0
    const s = await openSheet('closing&installed', (emulated) => ({
      ...prepared((p) => {
        requests++
        return p
      })(emulated),
      now: () => Date.now() + moved,
    }))
    sheet = s
    await s.press('Review $10')
    await reviewed(s)
    window.__wallet.next = 'connect-held'
    await s.press('Add $10 and cancel the withdrawal')
    await s.press(/Freighter/)
    // The fixture's wallet asks after 0.3 s.
    await s.until(() => window.__wallet.next === 'approve', 'asked the wallet')
    expect(requests).toBe(1)
    return {
      s,
      requests: () => requests,
      later: (ms: number) => {
        moved = ms
      },
    }
  }

  it('asks a wallet chosen for the review to sign at once, while the review is recent', async () => {
    const { s, requests } = await picked()
    window.__wallet.answerConnect('connect')
    await s.until(
      () => s.text().includes('Added $10.00.'),
      'said the money was added'
    )
    expect(requests()).toBe(1)
    expect(consents).toEqual([{ cancelsWithdrawal: true }])
  })

  it('asks a chosen wallet to sign nothing once the review is old, and shows a new one', async () => {
    const { s, requests, later } = await picked()
    later(STALE_MS + 1_000)
    window.__wallet.answerConnect('connect')
    await s.until(() => requests() === 2, 'prepared the request again')
    await reviewed(s)
    await s.run(700)
    expect(consents).toEqual([])
    expect(window.__wallet.log.signed).toEqual([])
    expect(window.__wallet.log.sent).toEqual([])
  })

  it('offers no withdrawal to a passkey account, which has no step for one here', async () => {
    sheet = await openSheet('closing&connected', (emulated) => ({
      ...noted(emulated),
      signer: 'passkey',
    }))
    await sheet.press('Review $10')
    await reviewed(sheet)
    underWay(sheet)
  })
})
