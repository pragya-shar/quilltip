// @vitest-environment happy-dom
/**
 * Balance's words for each kind of money a reader holds
 * (components/pocket/SpendableSection.tsx), from the money layer's own
 * view of the server's session: practice money only,
 * practice money spent, both pots, and own money only. Every
 * sentence must be true for that reader.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/components/pocket/money/QuickTipsSection', () => ({
  QuickTipsSection: () => h('p', { 'data-quick-tips': '' }, 'Quick tips'),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/pocket',
  useRouter: () => ({ push: () => {} }),
}))

import { SpendableSection } from '@/components/pocket/SpendableSection'
import { sheetStack } from '@/shell/sheetStack'
import {
  PocketSourceContext,
  unwiredSource,
  type MoneyAct,
  type PocketSource,
} from '@/lib/pocket/source'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import type { BalanceView } from '@/lib/payments/types'
import type { SessionRead } from '@/lib/payments/views'
import {
  clearAddedDeposit,
  noteAddedDeposit,
  useAddedDeposit,
} from '@/lib/pocket/addedDeposit'
import type { DepositReceipt } from '@/lib/addMoney/services'
import {
  practiceAndOwnSession,
  practiceSession,
  practiceSpentSession,
  practiceView,
} from '../../e2e/fixtures/pocket/practiceSessions'
import { closingView } from '../../e2e/fixtures/pocket/closingSessions'

const NOW = Date.UTC(2026, 11, 2, 18, 30, 0)

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
  sheetStack.closeAll()
})

async function words(
  balance: BalanceView,
  source: Partial<PocketSource> = {},
  quiet = false
): Promise<HTMLElement> {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () =>
    root!.render(
      h(
        PocketSourceContext.Provider,
        {
          value: {
            ...unwiredSource,
            useWired: () => true,
            format: { money: formatMoney, token: formatTokenAmount },
            useBalance: () => balance,
            ...source,
          },
        },
        h(SpendableSection, { balance, compact: quiet, quiet })
      )
    )
  )
  return el
}

const text = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ')

/** Nothing a practice reader should meet: a conversion, tokens, wallets. */
const NEVER_FOR_PRACTICE = [
  /≈/,
  /Lumens/,
  /XLM/,
  /Exact amount/,
  /Stellar testnet wallet/,
  /Add testnet money/,
  /Quick tips/,
]

describe('practice money only', () => {
  it('says what it is, exactly, on the phone that holds its key', async () => {
    const el = await words(practiceView(practiceSession(NOW), NOW))
    const t = text(el)
    expect(t).toContain('$4.00')
    expect(t).toContain(
      'Practice money from Quilltip. On this phone, tips from it need no approval. It can only be tipped.'
    )
    expect(t).toContain('Adding your own money comes later.')
    expect(t).toMatch(/\$1\.00.* in tips on its way to writers\./)
    for (const never of NEVER_FOR_PRACTICE) expect(t).not.toMatch(never)
    expect(el.querySelector('[data-quick-tips]')).toBeNull()
    // The figure is not a button: there is no other amount to show.
    expect(el.querySelector('button')).toBeNull()
  })

  it('promises nothing about this phone when it holds no practice key', async () => {
    const el = await words(practiceView(practiceSession(NOW), NOW, false))
    const t = text(el)
    expect(t).toContain('Practice money from Quilltip. It can only be tipped.')
    expect(t).not.toMatch(/On this phone/)
  })

  it('once spent, shows $0.00 and no line about practice money left', async () => {
    const el = await words(practiceView(practiceSpentSession(NOW), NOW))
    const t = text(el)
    expect(t).toContain('$0.00')
    expect(t).not.toMatch(/Practice money from Quilltip/)
    expect(t).toContain('Adding your own money comes later.')
    for (const never of NEVER_FOR_PRACTICE) expect(t).not.toMatch(never)
    expect(el.querySelector('[data-quick-tips]')).toBeNull()
  })

  it('while the practice money waits for the index, says it is on its way', async () => {
    const s = {
      ...practiceSession(NOW),
      status: 'none',
      tokens: [],
      practice: {
        started: true,
        keyHere: false,
        grantsOn: true,
        grantWaiting: true,
      },
    } as unknown as NonNullable<SessionRead>
    const el = await words(practiceView(s, NOW))
    const t = text(el)
    expect(t).toContain('$0.00')
    expect(t).toContain('Your practice money is on its way.')
    expect(t).toContain('Adding your own money comes later.')
    for (const never of NEVER_FOR_PRACTICE) expect(t).not.toMatch(never)
  })
})

describe('both pots', () => {
  it('shows one converted figure and the practice money in it', async () => {
    const el = await words(practiceView(practiceAndOwnSession(NOW), NOW))
    const t = text(el)
    expect(t).toMatch(/≈/)
    expect(t).toContain(
      'Includes $2.00 of practice money. It can only be tipped.'
    )
    expect(t).toContain(
      'Held in Lumens. The dollar figure moves with the price.'
    )
    expect(t).not.toMatch(/Practice money from Quilltip/)
    expect(t).not.toMatch(/Adding your own money/)
    expect(el.querySelector('[data-quick-tips]')).not.toBeNull()
  })
})

describe('a withdrawal that can be made now', () => {
  /** The names a screen reader lists the balance's section by. */
  const sectionNames = (el: HTMLElement) =>
    [...el.querySelectorAll('section.qt-pocket__spend')].map((section) =>
      section.getAttribute('aria-label')
    )

  it('names only the money the reader added when practice money stays', async () => {
    const el = await words(closingView('closing-ready-both', NOW))
    expect(sectionNames(el)).toEqual(['In your balance'])
    const t = text(el)
    expect(t).toContain(
      'Includes $0.38 of practice money. It stays in your balance.'
    )
    expect(t).toContain(
      'The money you added can now be withdrawn to your wallet. Tipping stays paused.'
    )
    expect(t).not.toContain('Your balance can now be withdrawn')
    expect(t).toContain('In your balance')
    expect(t).not.toContain('Comes back to you')
  })

  it('says of practice money alone where it is, never that it comes back', async () => {
    const el = await words(closingView('closing-ready-practice', NOW))
    expect(sectionNames(el)).toEqual(['In your balance'])
    const t = text(el)
    expect(t).toContain('$0.38')
    expect(t).toContain('In your balance')
    expect(t).not.toContain('Comes back to you')
  })

  it('names the balance when it is all the reader’s own', async () => {
    const el = await words(closingView('closing-ready', NOW))
    expect(sectionNames(el)).toEqual(['Comes back to you'])
    const t = text(el)
    expect(t).toContain(
      'Your balance can now be withdrawn to your wallet. Tipping stays paused.'
    )
    expect(t).toContain('Comes back to you')
    expect(t).not.toMatch(/practice money/i)
  })
})

describe('a deposit Stellar testnet confirmed that the balance does not show', () => {
  const HASH = 'aa'.repeat(32)
  const OWN = {
    userId: 'reader',
    address: 'G'.padEnd(56, 'A'),
    hash: HASH,
    amount: '785545955',
    cents: 1000,
  }
  afterEach(() => clearAddedDeposit(HASH))
  /** The page of this reader, with this tab's real note, and the deposit's
   * receipt as the server answers it (null: not in the balance yet). */
  const page = async (
    balance: BalanceView,
    quiet = false,
    receipt: () => DepositReceipt | null | undefined = () => null
  ) => {
    const el = await words(
      balance,
      { useAddedDeposit: () => useAddedDeposit('reader', receipt) },
      quiet
    )
    const said = [...el.querySelectorAll<HTMLElement>('[role="status"]')].map(
      text
    )
    await act(async () => root?.unmount())
    root = null
    return said
  }
  const SAID = ['$10.00 added on Stellar testnet. Your balance is updating.']
  /** A person who never held a balance: the server answered none. */
  const noBalance = () =>
    practiceView(
      {
        ...practiceAndOwnSession(NOW),
        status: 'none',
        tokens: [],
        practice: undefined,
      } as unknown as NonNullable<SessionRead>,
      NOW
    )
  const withBalance = () => practiceView(practiceAndOwnSession(NOW), NOW)

  it('is said after a first deposit, with no balance yet, as with one', async () => {
    expect(noBalance().status).toBe('none')
    noteAddedDeposit({ ...OWN, confirmedAt: Date.now() })
    for (const quiet of [false, true]) {
      expect(await page(noBalance(), quiet)).toEqual(SAID)
      expect(await page(withBalance(), quiet)).toEqual(SAID)
    }
  })

  it('with no balance and no confirmed deposit, says nothing', async () => {
    for (const quiet of [false, true])
      expect(await page(noBalance(), quiet)).toEqual([])
  })

  it('never says another reader’s deposit', async () => {
    noteAddedDeposit({
      ...OWN,
      userId: 'another-reader',
      confirmedAt: Date.now(),
    })
    for (const quiet of [false, true]) {
      expect(await page(noBalance(), quiet)).toEqual([])
      expect(await page(withBalance(), quiet)).toEqual([])
    }
  })

  it('says nothing while the server has not said whether the balance holds it, and ends once it does', async () => {
    noteAddedDeposit({ ...OWN, confirmedAt: Date.now() })
    expect(await page(noBalance(), false, () => undefined)).toEqual([])
    const { address, amount } = OWN
    expect(
      await page(noBalance(), false, () => ({
        txHash: HASH,
        address,
        amount,
      }))
    ).toEqual([])
    // The note went with the receipt.
    expect(await page(noBalance())).toEqual([])
  })

  it('says nothing beside a balance that is not known', async () => {
    noteAddedDeposit({ ...OWN, confirmedAt: Date.now() })
    for (const status of ['loading', 'unavailable', 'signed-out'] as const)
      expect(
        await page({ ...noBalance(), status, available: null }),
        status
      ).toEqual([])
  })
})

/** The sheets the page asked the shell to open. */
const opened = () =>
  sheetStack
    .get()
    .filter((entry) => entry.open)
    .map(({ id, props }) => ({ id, props }))

describe('the way to add money', () => {
  const both = () => practiceView(practiceAndOwnSession(NOW), NOW)
  const ADDS: MoneyAct = {
    label: 'Add $10',
    state: { phase: 'idle' },
    start: () => {},
    reset: () => {},
  }
  const press = (el: HTMLElement, name: string) =>
    act(async () => {
      ;[...el.querySelectorAll<HTMLElement>('a, button')]
        .find((b) => b.textContent?.trim() === name)!
        .click()
    })

  it('tells the sheet the practice money in the dollars the page states', async () => {
    const el = await words(both())
    expect(text(el)).toContain('Includes $2.00 of practice money.')
    await press(el, 'Add testnet money')
    expect(opened()).toEqual([
      { id: 'add-money', props: { practice: '$2.00' } },
    ])
  })

  it('tells it the same from the button', async () => {
    const el = await words(both(), { useAddMoney: () => ADDS })
    await press(el, 'Add money')
    expect(opened()).toEqual([
      { id: 'add-money', props: { practice: '$2.00' } },
    ])
  })

  it('says nothing of practice money when the page states none', async () => {
    const el = await words({ ...both(), holds: 'own' })
    expect(text(el)).not.toMatch(/practice money/i)
    await press(el, 'Add testnet money')
    expect(opened()).toEqual([{ id: 'add-money', props: undefined }])
  })
})

describe('own money only', () => {
  it('is unchanged: converted, held in Lumens, money from a wallet', async () => {
    const s = practiceSession(NOW)
    const own = {
      ...s,
      practice: { ...s.practice!, started: false },
      tokens: [
        {
          ...s.tokens[0]!,
          gift: '0',
          pots: {
            gift: { available: '0', availableCents: 0, converted: true },
            own: {
              available: s.tokens[0]!.available,
              availableCents: 500,
              converted: true,
            },
          },
        },
      ],
    } as NonNullable<SessionRead>
    const el = await words(practiceView(own, NOW))
    const t = text(el)
    expect(t).toMatch(/≈/)
    expect(t).toContain(
      'Held in Lumens. The dollar figure moves with the price.'
    )
    expect(t).toContain('Money comes from a Stellar testnet wallet.')
    expect(t).not.toMatch(/practice money/i)
    expect(el.querySelector('[data-quick-tips]')).not.toBeNull()
  })
})
