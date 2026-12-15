'use client'

import { useRef } from 'react'
import './receipt.css'
import { Button } from '@/system/components/Button'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { PassageMark } from '@/system/components/PassageMark'
import { Prose } from '@/system/components/Prose'
import { TestnetNote } from '@/system/components/TestnetNote'
import { TextLink } from '@/system/components/TextLink'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { useSupporterNumber } from '@/hooks/payments/useSupporterNumber'
import { roundCents, writerShareCents } from '@/convex/lib/authorEarnings'
import { formatMoney } from '@/lib/payments/money'
import type { ReceiptProps } from '../receipt'
import { SupporterLine } from '@/components/payments/SupporterLine'
import { FollowWriter } from './FollowWriter'
import { ReceiptShare } from './ReceiptShare'
import { useFootPins } from './useFootPins'
import { useMoreBelow } from './useMoreBelow'

export { ReceiptShare } from './ReceiptShare'

/**
 * The receipt for a tip the server accepted: what was sent, to whom, for
 * which line, how it splits (97.5% to the writer, 2.5% to Quilltip, by the
 * server's own rule), from where, and that it is final. It names nobody
 * publicly and offers to share the line or article. A lazily loaded sheet
 * body (`shell/sheets/read.ts`): its code loads when it first opens.
 */
export default function Receipt({
  props,
  close,
  open,
}: SheetBodyProps<ReceiptProps>) {
  const cents = props.amount.cents
  const writerCents = writerShareCents(cents)
  const quilltipCents = roundCents(cents - writerCents)
  const supporter = useSupporterNumber(props.requestId)
  const end = useRef<HTMLSpanElement>(null)
  const more = useMoreBelow(end)
  const foot = useRef<HTMLDivElement>(null)
  const pins = useFootPins(foot)
  const {
    id: writerId,
    name: writerName,
    firstName: writer,
    username,
  } = props.article.writer
  return (
    <div className="qt-receipt">
      <MoneyFigure size="l" value={props.amount} />
      <p className="qt-receipt__to">
        to <bdi>{writerName}</bdi> for{' '}
        {props.line ? 'this line' : `“${props.article.title}”`}
      </p>
      <SupporterLine number={supporter} />
      {props.line ? (
        <Prose variant="line" className="qt-receipt__line">
          <p>
            <PassageMark state="mine">{props.line.text}</PassageMark>
          </p>
        </Prose>
      ) : null}
      <dl className="qt-receipt__rows">
        <div className="qt-receipt__row">
          <dt>
            To <bdi>{writer}</bdi>
          </dt>
          <dd>{formatMoney(writerCents)} (97.5%)</dd>
        </div>
        <div className="qt-receipt__row">
          <dt>To Quilltip</dt>
          <dd>{formatMoney(quilltipCents)} (2.5%)</dd>
        </div>
        {/* The two facts a short screen leaves out (receipt.css). */}
        <div className="qt-receipt__row" data-spare>
          <dt>From</dt>
          <dd>Your balance</dd>
        </div>
        <div className="qt-receipt__row" data-spare>
          <dt>Status</dt>
          <dd>Final</dd>
        </div>
      </dl>
      <TestnetNote />
      {/* Pinned together at the bottom where there is room; `data-more` while
          the receipt goes on behind them, so its last line, the testnet one,
          is not missed. */}
      <div
        className="qt-receipt__foot"
        ref={foot}
        data-pins={pins || undefined}
        data-more={more || undefined}
      >
        {/* Next steps after the tip: quiet actions, one row that wraps.
            Follow leads: a reader who just tipped is readiest for it. Leaving
            closes the receipt first, so nothing stays open over the next
            page and Back returns to the article without it. */}
        <div
          className="qt-receipt__next"
          onClickCapture={(event) => {
            if ((event.target as HTMLElement).closest('a')) close()
          }}
        >
          {writerId ? (
            <FollowWriter writerId={writerId} writer={writer} />
          ) : null}
          <div className="qt-receipt__more">
            <TextLink href={`/${username}`} variant="standalone">
              {/* One box: the link is a flex container, where the words and
                  the name apart would lose the space between them. */}
              <span>
                More from <bdi>{writer}</bdi>
              </span>
            </TextLink>
          </div>
        </div>
        <div className="qt-receipt__actions">
          <ReceiptShare {...props} open={open} />
          <Button variant="primary" block onClick={close}>
            Keep reading
          </Button>
        </div>
      </div>
      <span className="qt-receipt__end" ref={end} aria-hidden="true" />
    </div>
  )
}
