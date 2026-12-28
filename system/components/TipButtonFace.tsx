import type { ReactNode } from 'react'
import { TipIcon } from '../icons'
import { Icon } from './Icon'

/**
 * What a tip button draws: its mark (the pen, which writes while the tip is
 * on its way), the words, the amount and any words `after` it. The first word
 * ("Tip"), the amount and what follows it stay whole while the rest (the
 * writer's name) shortens: money.css.
 */
export function TipButtonFace({
  words,
  amount,
  after,
  mark = <Icon icon={TipIcon} size={20} />,
}: {
  words: string
  amount?: string | null
  after?: string | null
  mark?: ReactNode
}) {
  const first = words.split(' ', 1)[0]!
  return (
    <>
      <span className="qt-tip__nib" aria-hidden="true">
        {mark}
      </span>
      <span className="qt-tip__label">
        <span className="qt-tip__words">
          <span className="qt-tip__first">{first}</span>
          {first.length < words.length ? (
            <span className="qt-tip__rest">
              <span>{words.slice(first.length)}</span>
            </span>
          ) : null}
        </span>{' '}
        {amount ? (
          <span className="qt-tip__amount">
            {after ? `${amount} ${after}` : amount}
          </span>
        ) : null}
      </span>
    </>
  )
}
