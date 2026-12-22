'use client'

import type { ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { usePocketSource } from '@/lib/pocket/source'
import { ADD_MONEY_LATER } from '@/lib/pocket/addMoneyWay'
import type { BalanceView } from '@/lib/pocket/types'
import {
  REFILL_ASKING,
  REFILL_FINE,
  REFILL_LABEL,
  refillApplies,
  refillLow,
} from '@/lib/pocket/practiceRefill'
import { usePracticeRefill } from '@/lib/pocket/usePracticeRefill'

const noAsk = () => null

/**
 * Practice money again, on the balance page (`lib/pocket/practiceRefill.ts`):
 * for a passkey account whose practice money left is below one gift, one
 * press that asks Quilltip's practice treasury, and one line for the answer
 * (on its way, or the server's refusal in its own sentence). It says what
 * the money is: Stellar testnet practice money with no cash value. Nothing
 * is approved and no tip is sent. `otherwise` is drawn when it is not
 * offered here.
 */
export function PracticeRefill({
  balance,
  passkey,
  otherwise = null,
}: {
  balance: BalanceView
  passkey: boolean | null
  otherwise?: ReactNode
}) {
  const source = usePocketSource()
  const usePracticeAsk = source.usePracticeAsk ?? noAsk
  const ask = usePracticeAsk()
  const { view, press } = usePracticeRefill(balance, ask)
  if (!ask || !refillApplies(balance, passkey) || !refillLow(balance))
    return <>{otherwise}</>
  return (
    <>
      <div className="qt-pocket__refill">
        {view.button ? (
          <Button
            variant="secondary"
            loading={view.button === 'busy'}
            onClick={press}
          >
            {view.button === 'busy' ? REFILL_ASKING : REFILL_LABEL}
          </Button>
        ) : null}
        {/* Always in the page, so a screen reader hears each new answer. */}
        <p className="qt-pocket__fine" role="status">
          {view.line}
        </p>
        <p className="qt-pocket__fine">{REFILL_FINE}</p>
      </div>
      <p className="qt-pocket__fine">{ADD_MONEY_LATER}</p>
    </>
  )
}
