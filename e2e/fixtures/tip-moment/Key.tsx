import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../../system/components/Icon'
import { FailIcon } from '../../../system/icons'
import { AmountChoices } from './AmountChoices'
import { Article } from './Article'
import { STORY } from './content'
import { payerWords, TESTNET, writerGets } from './model'
import { ReceiptActions } from './ReceiptActions'
import { SaidAloud } from './SaidAloud'
import { ThumbKey } from './ThumbKey'
import { Tucked } from './Tucked'
import type { TipMoment } from './useTipMoment'

/** Direction 3. The thumb is the stage: one round key, and the receipt opens
 * out of it. */
export function Key({ tip }: { tip: TipMoment }) {
  const [hold, setHold] = useState<'off' | 'held' | 'away'>('off')
  const title = useRef<HTMLHeadingElement>(null)
  const { phase } = tip
  const words = payerWords(tip.payer, tip.amount)
  useEffect(() => {
    if (phase === 'sent') title.current?.focus({ preventScroll: true })
  }, [phase])
  return (
    <>
      <Article sent={phase === 'sent'} />
      {phase === 'sent' && !tip.tucked ? (
        <section className="tm-burst" aria-label="Receipt">
          <h2 ref={title} tabIndex={-1}>
            <span>${tip.amount}</span>
            <span>
              to <bdi>{STORY.writer}</bdi>
            </span>
          </h2>
          <blockquote>{STORY.line}</blockquote>
          <p className="tm-facts">
            Sent. {STORY.firstName} gets {writerGets(tip.amount)} (97.5%).{' '}
            {words.from} {TESTNET}
          </p>
          <ReceiptActions payer={tip.payer} />
        </section>
      ) : (
        <div className="tm-dock" data-kind="key" data-phase={phase}>
          {phase === 'sent' ? (
            <Tucked tip={tip} />
          ) : (
            <>
              <div className="tm-key__words">
                {tip.failure ? (
                  <p className="tm-why">
                    <Icon icon={FailIcon} size={20} />
                    <span>{tip.failure.reason}</span>
                  </p>
                ) : (
                  <p className="tm-note">
                    <strong>
                      {hold === 'held'
                        ? 'Let go to send. Slide off to stop.'
                        : hold === 'away'
                          ? 'Let go: nothing is sent.'
                          : phase === 'approving'
                            ? 'Approve in wallet'
                            : phase === 'sending'
                              ? tip.still
                                ? 'Still sending. You can keep reading.'
                                : `Sending $${tip.amount}`
                              : words.label}
                    </strong>
                    <span>
                      {tip.busy ? null : `${words.note} `}
                      {TESTNET}
                    </span>
                  </p>
                )}
                {tip.payer === 'guest' || tip.failure || tip.busy ? null : (
                  <AmountChoices value={tip.amount} onChange={tip.setAmount} />
                )}
              </div>
              {tip.failure ? (
                <button type="button" className="tm-go" onClick={tip.next}>
                  <span>{tip.failure.next}</span>
                </button>
              ) : tip.busy ? (
                <div className="tm-key" data-busy="">
                  <svg viewBox="0 0 96 96" aria-hidden="true">
                    <circle cx="48" cy="48" r="45" pathLength="100" />
                  </svg>
                  <span aria-hidden="true">${tip.amount}</span>
                </div>
              ) : (
                <ThumbKey tip={tip} onHold={setHold} />
              )}
            </>
          )}
        </div>
      )}
      <SaidAloud tip={tip} />
    </>
  )
}
