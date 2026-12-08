'use client'

import { AddMoneyLink } from './money/AddMoneyLink'
import { QuickTipsSection } from './money/QuickTipsSection'
import type { BalanceView } from '@/lib/pocket/types'

/**
 * Below a writer's earnings when the tip balance is empty: one line about
 * adding money, true for this account (a passkey account cannot be funded
 * from a wallet), and no line until that is known. Quick tips stay here, so
 * a device's quick tips can still be turned off.
 */
export function QuietAdd({
  balance,
  passkey,
}: {
  balance: BalanceView
  passkey: boolean | null
}) {
  const practice = balance.holds === 'practice'
  const line =
    practice && balance.practice?.grantWaiting ? (
      <p className="qt-pocket__fine">Your practice money is on its way.</p>
    ) : practice || passkey === true ? (
      <p className="qt-pocket__fine">Adding your own money comes later.</p>
    ) : passkey === false ? (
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
