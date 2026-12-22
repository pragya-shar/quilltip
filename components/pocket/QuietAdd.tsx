'use client'

import type { ReactNode } from 'react'
import { AddMoneyLink } from './money/AddMoneyLink'
import { OtherDevices } from './OtherDevices'
import { PracticeRefill } from './PracticeRefill'
import { QuickTipsSection } from './money/QuickTipsSection'
import type { BalanceView } from '@/lib/pocket/types'
import {
  ADD_MONEY_LATER,
  addMoneyWay,
  PRACTICE_ON_ITS_WAY,
} from '@/lib/pocket/addMoneyWay'

/**
 * Below a writer's earnings when the tip balance is empty: one line about
 * adding money, true for this account (`addMoneyWay`: a passkey account
 * cannot be funded from a wallet), and no line until that is known. Where
 * the server offers a passkey account practice money again, that press
 * stands above the line (`PracticeRefill`). Quick tips stay here, so a
 * device's quick tips can still be turned off; for practice money, those
 * of the reader's other devices (`OtherDevices`).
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
    way === 'on-its-way' ? (
      <p className="qt-pocket__fine">{PRACTICE_ON_ITS_WAY}</p>
    ) : way === 'later' ? (
      <PracticeRefill
        balance={balance}
        passkey={passkey}
        otherwise={<p className="qt-pocket__fine">{ADD_MONEY_LATER}</p>}
      />
    ) : way === 'add' ? (
      <AddMoneyLink variant="quiet">Add testnet money</AddMoneyLink>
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
      {practice ? <OtherDevices balance={balance} /> : <QuickTipsSection />}
    </>
  )
}
