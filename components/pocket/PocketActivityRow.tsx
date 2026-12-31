'use client'

import { ActivityRow } from '@/system/components/ActivityRow'
import { Avatar } from '@/system/components/Avatar'
import { Icon } from '@/system/components/Icon'
import { TipIcon } from '@/system/icons'
import { sheetStack } from '@/shell/sheetStack'
import { ThankedYou } from '@/components/payments/ThankedYou'
import type { Thanks } from '@/lib/payments/thanks'
import { tipCounts } from '@/lib/payments/tipCounts'
import { KEPT_TITLE, rowWords, whenShort } from './copy'
import { rowAmount, rowSpoken, shareReadsZero } from './rowAmount'
import { RECEIPT_SHEET } from './sheetIds'
import { ThankAction } from './ThankAction'
import { useWaitingState } from './useWaitingState'
import type { ActivityItem, BalanceView } from '@/lib/pocket/types'

/**
 * One money movement; the whole row opens its receipt as a sheet. A tip you
 * sent shows the tip as sent ("−$1.00"); a tip to you shows your share and
 * the tip it came from ("+$0.0975", "from a $0.10 tip"). A tip paid only in
 * part shows what was paid, so the rows agree with the figures above them.
 * A tip received never names the reader. Thanks: a tip you sent says when
 * its writer thanked you; a tip to you that counts has "Say thanks", in a
 * place held from the start so the row never moves when its state answers.
 */
export function PocketActivityRow({
  item,
  now,
  thanks = null,
  underWords,
  balance,
}: {
  item: ActivityItem
  now: number
  thanks?: Thanks | null
  /** It stands under the words it was given for, so it does not repeat
   * them. One that arrived says this: where its money is now. */
  underWords?: string
  /** What the reader can tip from, for a tip kept unsent. */
  balance?: BalanceView
}) {
  const words = rowWords(item, useWaitingState(item, { balance }).state)
  const short = words.short || (underWords ?? '')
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
  const unpaid = words.waitingForBalance === true
  // A share that reads $0.00 draws no amount; the row says its status.
  const zero = shareReadsZero(item)
  // Every row that shows a status says it in its name, before any amount:
  // the status sits outside the control, so a screen reader on Tab would
  // otherwise hear a tip that waits for the reader, or is on its way, as one
  // that arrived. A tip that arrived shows none, except under its words.
  const said = unpaid
    ? ['waiting for balance']
    : zero
      ? [short]
      : [short, rowSpoken(amount, sign)]
  const label = [name, ...said, 'open receipt'].filter(Boolean).join(', ')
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
      about={
        item.kept || underWords
          ? undefined
          : (item.passage ?? item.article.title)
      }
      amount={unpaid || zero ? undefined : amount}
      direction={reader ? 'out' : 'in'}
      status={words.status}
      statusText={short}
      detail={
        !reader ? (
          `from a ${item.amount.display} tip`
        ) : thanks?.thanked ? (
          <ThankedYou writerName={thanks.writerName} />
        ) : undefined
      }
      action={
        !reader && tipCounts(item) ? (
          <ThankAction item={item} thanks={thanks} />
        ) : undefined
      }
      time={unpaid ? undefined : whenShort(item.at, now)}
      onPress={() => sheetStack.open(RECEIPT_SHEET, { item })}
    />
  )
}
