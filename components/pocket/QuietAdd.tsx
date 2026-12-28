'use client'

import type { ReactNode } from 'react'
import { BeforeMoney } from './BeforeMoney'
import { AddMoneyLink } from './money/AddMoneyLink'
import { PracticeRefill } from './PracticeRefill'
import { QuickTipsSection } from './money/QuickTipsSection'
import type { BalanceView } from '@/lib/pocket/types'
import { ADD_MONEY_LATER, addMoneyWay } from '@/lib/pocket/addMoneyWay'

/**
 * Below a writer's earnings when the tip balance is empty: one line about
 * adding money, true for this account (`addMoneyWay`: a passkey account
 * cannot be funded from a wallet), and no line until that is known. What
 * stands before such an account's first money is said there (`BeforeMoney`).
 * Where the server offers a passkey account practice money again, that press
 * stands above the line (`PracticeRefill`). Quick tips stay here, so a
 * device's quick tips can still be turned off.
 * `lead`: a line said above it (a deposit the balance does not show yet).
 */
export function QuietAdd({
  balance,
  passkey,
  lead = null,
}: {
  balance: BalanceView
  passkey: boolean | null
  lead?: ReactNode
}) {
  const practice = balance.holds === 'practice'
  const way = addMoneyWay(balance, passkey)
  const line =
    way === 'add' ? (
      <AddMoneyLink variant="quiet">Add testnet money</AddMoneyLink>
    ) : way ? (
      <>
        {/* One place for every line, so focus on it stays as it changes. */}
        <BeforeMoney balance={balance} way={way} />
        {way === 'later' ? (
          <PracticeRefill
            balance={balance}
            passkey={passkey}
            otherwise={<p className="qt-pocket__fine">{ADD_MONEY_LATER}</p>}
          />
        ) : null}
      </>
    ) : null
  return (
    <>
      {line || lead ? (
        <section
          className="qt-pocket__spend qt-pocket__quiet"
          aria-label="Add money"
        >
          {lead}
          {line}
        </section>
      ) : null}
      {practice ? null : <QuickTipsSection />}
    </>
  )
}
