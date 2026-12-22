'use client'

import type { ReactNode } from 'react'
import { usePocketSource } from '@/lib/pocket/source'
import { ADD_MONEY_LATER } from '@/lib/pocket/addMoneyWay'
import type { BalanceView } from '@/lib/pocket/types'
import { usePracticeRefill } from '@/lib/pocket/usePracticeRefill'
import { PracticeRefillOffer } from './PracticeRefillOffer'

const noAsk = () => null

/**
 * Practice money again, on the balance page (`lib/pocket/practiceRefill.ts`):
 * where the server offers a passkey account more of it on this phone, one
 * press that asks Quilltip's practice treasury, and one line for the
 * answer. It says what the money is: Stellar testnet practice money with
 * no cash value, and not the reader's own. Nothing is approved and no tip
 * is sent. With nothing offered and nothing answered, only `otherwise` is
 * drawn: the account's lines, with no word of a refill.
 */
export function PracticeRefill({
  balance,
  passkey,
  otherwise,
}: {
  balance: BalanceView
  passkey: boolean | null
  otherwise: ReactNode
}) {
  const source = usePocketSource()
  const ask = (source.usePracticeAsk ?? noAsk)()
  const { view, press } = usePracticeRefill(balance, passkey, ask)
  if (!view) return <>{otherwise}</>
  return (
    <>
      <PracticeRefillOffer view={view} onPress={press} />
      <p className="qt-pocket__fine">{ADD_MONEY_LATER}</p>
    </>
  )
}
