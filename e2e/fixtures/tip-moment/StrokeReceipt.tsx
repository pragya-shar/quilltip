import { useEffect, useRef } from 'react'
import { Icon } from '../../../system/components/Icon'
import { DoneIcon } from '../../../system/icons'
import { STORY } from './content'
import { payerWords, TESTNET, writerGets } from './model'
import { ReceiptActions } from './ReceiptActions'
import type { TipMoment } from './useTipMoment'

/** The receipt, risen from the bar that sent it. No scrim, no title, no close
 * button: the article goes on behind it and reading on puts it away. */
export function StrokeReceipt({ tip }: { tip: TipMoment }) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus({ preventScroll: true }), [])
  return (
    <section className="tm-receipt" aria-label="Receipt">
      <h2 ref={title} tabIndex={-1}>
        <span className="tm-tick" aria-hidden="true">
          <Icon icon={DoneIcon} size={20} />
        </span>
        <span>
          Sent ${tip.amount} to <bdi>{STORY.writer}</bdi>
        </span>
      </h2>
      <blockquote>{STORY.line}</blockquote>
      <p className="tm-facts">
        {STORY.firstName} gets {writerGets(tip.amount)} of it (97.5%).{' '}
        {payerWords(tip.payer, tip.amount).from} {TESTNET}
      </p>
      <ReceiptActions payer={tip.payer} />
    </section>
  )
}
