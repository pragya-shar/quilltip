import { useEffect, useRef } from 'react'
import { Icon } from '../../../system/components/Icon'
import { IconButton } from '../../../system/components/IconButton'
import { FailIcon, KeepIcon, ShareIcon, TipIcon } from '../../../system/icons'
import { AmountChoices } from './AmountChoices'
import { Article } from './Article'
import { inkOn, type Ink } from './ink'
import { payerWords, TESTNET } from './model'
import { SaidAloud } from './SaidAloud'
import { StrokeButton } from './StrokeButton'
import { StrokeReceipt } from './StrokeReceipt'
import { Tucked } from './Tucked'
import type { TipMoment } from './useTipMoment'

/** Direction 1. The sentence is the stage: pressing inks it. */
export function Stroke({ tip }: { tip: TipMoment }) {
  const column = useRef<HTMLDivElement>(null)
  const ink = useRef<Ink | null>(null)
  const { phase, expected, payer } = tip
  const words = payerWords(payer, tip.amount)

  useEffect(() => {
    const prose = column.current?.querySelector<HTMLElement>('.qt-prose')
    const mark = prose?.querySelector<HTMLElement>('.tm-line')
    if (!prose || !mark) return
    ink.current = inkOn(mark, prose)
    return () => ink.current?.destroy()
  }, [])
  useEffect(() => {
    if (phase === 'approving') ink.current?.to(1)
    if (phase === 'sending') {
      ink.current?.to(1)
      if (payer !== 'balance') ink.current?.wait(expected)
    }
    if (phase === 'failed') ink.current?.lift()
    if (phase === 'sent') {
      // The system's flood takes the line from here (PassageMark, fresh).
      const done = setTimeout(() => ink.current?.destroy(), 700)
      return () => clearTimeout(done)
    }
  }, [phase, expected, payer])

  return (
    <>
      <Article sent={phase === 'sent'} column={column} />
      <div className="tm-dock" data-phase={phase}>
        {phase === 'sent' ? (
          tip.tucked ? (
            <Tucked tip={tip} />
          ) : (
            <StrokeReceipt tip={tip} />
          )
        ) : (
          <>
            <div className="tm-dock__top">
              {tip.failure ? (
                <p className="tm-why">
                  <Icon icon={FailIcon} size={20} />
                  <span>{tip.failure.reason}</span>
                </p>
              ) : (
                <p className="tm-note">
                  <strong>
                    {tip.still
                      ? 'Still sending. You can keep reading.'
                      : words.note}
                  </strong>
                  <span>{TESTNET}</span>
                </p>
              )}
              {tip.failure ? null : (
                <>
                  <IconButton icon={KeepIcon} label="Keep this line" />
                  <IconButton icon={ShareIcon} label="Share this line" />
                </>
              )}
            </div>
            <div className="tm-dock__row">
              {payer === 'guest' || tip.failure ? null : (
                <AmountChoices
                  value={tip.amount}
                  disabled={tip.busy}
                  onChange={tip.setAmount}
                />
              )}
              {tip.busy ? (
                <div className="tm-go" data-busy="">
                  <span className="tm-go__nib" aria-hidden="true">
                    <Icon icon={TipIcon} size={20} />
                  </span>
                  <span>
                    {phase === 'approving'
                      ? 'Approve in wallet'
                      : `Sending $${tip.amount}`}
                  </span>
                </div>
              ) : tip.failure ? (
                <button type="button" className="tm-go" onClick={tip.next}>
                  <span>{tip.failure.next}</span>
                </button>
              ) : (
                <StrokeButton tip={tip} ink={ink} />
              )}
            </div>
          </>
        )}
      </div>
      <SaidAloud tip={tip} />
    </>
  )
}
