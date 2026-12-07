'use client'

import { AddMoneyLink } from './money/AddMoneyLink'
import type { BalanceView } from '@/lib/pocket/types'

/** The one line under a writer's earnings when the tip balance is empty. */
export function QuietAdd({
  balance,
  passkey,
}: {
  balance: BalanceView
  passkey: boolean | null
}) {
  const practice = balance.holds === 'practice'
  return (
    <section className="qt-pocket__spend" aria-label="Ready to tip">
      {practice && balance.practice?.grantWaiting ? (
        <p className="qt-pocket__fine">Your practice money is on its way.</p>
      ) : practice || passkey === true ? (
        <p className="qt-pocket__fine">Adding your own money comes later.</p>
      ) : passkey === false ? (
        <AddMoneyLink variant="quiet">Add testnet money</AddMoneyLink>
      ) : null}
    </section>
  )
}
