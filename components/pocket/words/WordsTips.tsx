'use client'

import { useMemo, useState } from 'react'
import { useNow } from '@/hooks/payments/useNow'
import { settlementDelayAfterMs } from '@/lib/payments/settlement-delay'
import { NO_THANKS } from '@/lib/payments/thanks'
import { tipCounts } from '@/lib/payments/tipCounts'
import { activityItemOf } from '@/lib/payments/views'
import { usePocketSource } from '@/lib/pocket/source'
import type { WordsEntry } from '@/lib/pocket/tippedWords'
import { warmSheet } from '@/shell/sheets/preload'
import { PocketActivityRow } from '../PocketActivityRow'
import { RECEIPT_SHEET } from '../sheetIds'
import { WordsPlace } from './WordsPlace'

/**
 * What opens under one line of words: the way to them in the article, and its
 * tips, as Pocket's own list shows them, each with its receipt and its "Say
 * thanks". Whether they were thanked is read for these tips only.
 */
export function WordsTips({ tips }: { tips: readonly WordsEntry[] }) {
  const source = usePocketSource()
  const { settlement } = source.useBalance()
  const now = useNow()
  // Late by the rule of every other list; paused settlement is never late.
  const lateMs = settlement.enabled
    ? settlementDelayAfterMs(settlement)
    : Number.POSITIVE_INFINITY
  const items = useMemo(
    () => tips.map((tip) => activityItemOf(tip, now, lateMs)),
    [tips, now, lateMs]
  )
  const useThanks = source.useThanks ?? noThanks
  const thanks = useThanks(
    items.filter((item) => tipCounts(item)).map(({ id }) => id)
  )
  // The newest tip when they opened: a later one asks nothing again.
  const [first] = useState(tips[0]!.id)
  return (
    <>
      <WordsPlace receiptId={first} />
      <ul
        className="qt-pocket__rows"
        data-role="writer"
        {...warmSheet(RECEIPT_SHEET)}
      >
        {items.map((item) => (
          <li key={item.id}>
            <PocketActivityRow
              item={item}
              now={now}
              thanks={thanks.of(item.id)}
              underWords
            />
          </li>
        ))}
      </ul>
    </>
  )
}

/** A source that reads no thanks. */
const noThanks = () => NO_THANKS
