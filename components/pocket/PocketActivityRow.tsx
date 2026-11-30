'use client'

import { ActivityRow } from '@/system/components/ActivityRow'
import { Avatar } from '@/system/components/Avatar'
import { Icon } from '@/system/components/Icon'
import { TipIcon } from '@/system/icons'
import { sheetStack } from '@/shell/sheetStack'
import { KEPT_TITLE, rowWords, whenShort } from './copy'
import { rowAmount, rowSpoken } from './rowAmount'
import { RECEIPT_SHEET } from './sheetIds'
import type { ActivityItem } from '@/lib/pocket/types'

/**
 * One money movement; the whole row opens its receipt as a sheet. A tip you
 * sent shows the tip as sent ("−$1.00"); a tip to you shows your share and
 * the tip it came from ("+$0.0975", "from a $0.10 tip"). A tip paid only in
 * part shows what was paid, so the rows agree with the figures above them.
 * A tip received never names the reader.
 */
export function PocketActivityRow({
  item,
  now,
}: {
  item: ActivityItem
  now: number
}) {
  const words = rowWords(item)
  const reader = item.role === 'reader'
  // A tip kept through a sign-out has no writer or line: its title alone.
  const name = item.kept
    ? KEPT_TITLE
    : reader
      ? item.counterparty.name
      : 'A reader'
  const amount = rowAmount(item)
  // The row's control is named by the person, the amount as a screen reader
  // says it, and what it opens: "A reader, plus 9.75 cents, open receipt".
  // The money layer's spoken text first, the system's helper otherwise. A
  // tip that did not complete carries no direction, as on screen.
  const sign = words.status === 'failed' ? '' : reader ? '−' : '+'
  // A tip waiting for the reader's balance states no amount and no time,
  // as the earlier tab pages did; its receipt has both.
  const waiting = words.waitingForBalance === true
  const said = waiting ? 'waiting for balance' : rowSpoken(amount, sign)
  const label = [name, said, 'open receipt'].filter(Boolean).join(', ')
  return (
    <ActivityRow
      lead={
        reader && !item.kept ? (
          <Avatar name={item.counterparty.name} size={42} decorative />
        ) : (
          <span className="qt-pocket__glyph">
            <Icon icon={TipIcon} size={20} />
          </span>
        )
      }
      name={name}
      label={label}
      about={item.kept ? undefined : (item.passage ?? item.article.title)}
      amount={waiting ? undefined : amount}
      direction={reader ? 'out' : 'in'}
      status={words.status}
      statusText={words.short}
      detail={reader ? undefined : `from a ${item.amount.display} tip`}
      time={waiting ? undefined : whenShort(item.at, now)}
      onPress={() => sheetStack.open(RECEIPT_SHEET, { item })}
    />
  )
}
