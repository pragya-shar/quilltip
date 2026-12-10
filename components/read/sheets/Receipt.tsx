'use client'

import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { Prose } from '@/system/components/Prose'
import { TestnetNote } from '@/system/components/TestnetNote'
import { DoneIcon } from '@/system/icons'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { roundCents, writerShareCents } from '@/convex/lib/authorEarnings'
import { formatMoney } from '@/lib/payments/money'
import { firstName } from '@/system/money/tip'
import type { ReceiptProps } from '../receipt'
import { ReceiptShare } from './ReceiptShare'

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
}: SheetBodyProps<ReceiptProps>) {
  const cents = props.amount.cents
  const writerCents = writerShareCents(cents)
  const quilltipCents = roundCents(cents - writerCents)
  const writerName = props.article.writer.name
  const writer = firstName(writerName) || writerName
  return (
    <div className="qt-receipt">
      <MoneyFigure size="l" value={props.amount} />
      <p className="qt-receipt__to">
        {props.line
          ? `to ${writerName} for this line`
          : `to ${writerName} for “${props.article.title}”`}
      </p>
      {props.line ? (
        <Prose variant="line" className="qt-receipt__line">
          <p>
            {/* A settled receipt uses the static mine mark and check. */}
            <mark className="qt-mark" data-state="mine">
              {props.line.text}
            </mark>
            <span className="qt-mark__check" aria-hidden="true">
              <Icon icon={DoneIcon} size={16} />
            </span>
          </p>
        </Prose>
      ) : null}
      <dl className="qt-receipt__rows">
        <div className="qt-receipt__row">
          <dt>To {writer}</dt>
          <dd>{formatMoney(writerCents)} (97.5%)</dd>
        </div>
        <div className="qt-receipt__row">
          <dt>To Quilltip</dt>
          <dd>{formatMoney(quilltipCents)} (2.5%)</dd>
        </div>
        <div className="qt-receipt__row">
          <dt>From</dt>
          <dd>Your balance</dd>
        </div>
        <div className="qt-receipt__row">
          <dt>Status</dt>
          <dd>Final</dd>
        </div>
      </dl>
      <TestnetNote />
      <ReceiptShare {...props} />
      <Button variant="primary" block onClick={close}>
        Keep reading
      </Button>
    </div>
  )
}
