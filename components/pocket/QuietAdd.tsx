'use client'

import { AddMoneyLink } from './money/AddMoneyLink'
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
 * cannot be funded from a wallet), and no line until that is known. A
 * passkey account that can ask for practice money again has that press
 * above the line (`PracticeRefill`). Quick
 * tips stay here, so a device's quick tips can still be turned off.
 */
export function QuietAdd({
  balance,
  passkey,
}: {
  balance: BalanceView
  passkey: boolean | null
}) {
  const practice = balance.holds === 'practice'
  const way = addMoneyWay(balance, passkey)
  const line =
    way === 'on-its-way' ? (
      <p className="qt-pocket__fine">{PRACTICE_ON_ITS_WAY}</p>
    ) : way === 'later' ? (
      <>
        <PracticeRefill balance={balance} passkey={passkey} />
        <p className="qt-pocket__fine">{ADD_MONEY_LATER}</p>
      </>
    ) : way === 'add' ? (
      <AddMoneyLink variant="quiet">Add testnet money</AddMoneyLink>
    ) : null
  return (
    <>
      {line ? (
        <section
          className="qt-pocket__spend qt-pocket__quiet"
          aria-label="Add money"
        >
          {line}
        </section>
      ) : null}
      {practice ? null : <QuickTipsSection />}
    </>
  )
}
