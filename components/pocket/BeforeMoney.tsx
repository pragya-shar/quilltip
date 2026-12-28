'use client'

import type { AddMoneyWay } from '@/lib/pocket/addMoneyWay'
import { openingLine, useOpenAgain } from '@/lib/pocket/openAgain'
import { usePocketSource } from '@/lib/pocket/source'
import type { BalanceView } from '@/lib/pocket/types'
import {
  FIRST_TIP_STILL,
  useFirstTipStill,
} from '@/lib/pocket/useFirstTipStill'
import { BeforeMoneyLine } from './BeforeMoneyLine'

const noAsk = () => null

/**
 * What stands between a reader and money to tip with, when no wallet can bring
 * it: a first tip they can still send, practice money on its way, or an
 * account that did not open. One line, and a press only where the reader alone
 * can ask for that account again (`lib/pocket/openAgain.ts`). Nothing where
 * none of these is so.
 */
export function BeforeMoney({
  balance,
  way,
}: {
  balance: Pick<BalanceView, 'practice'>
  way: AddMoneyWay
}) {
  // Its start asks for the account by itself: no press beside it.
  const firstTipStill = useFirstTipStill(balance)
  const ask = (usePocketSource().useAskOpening ?? noAsk)()
  const practice = balance.practice ?? null
  const { phase, press } = useOpenAgain(practice?.opening, ask)
  const line = firstTipStill
    ? FIRST_TIP_STILL
    : way === 'not-open' || way === 'on-its-way'
      ? openingLine(practice, phase)
      : null
  return line ? (
    <BeforeMoneyLine
      line={line}
      busy={phase === 'asking'}
      onPress={way === 'not-open' ? press : null}
    />
  ) : null
}
