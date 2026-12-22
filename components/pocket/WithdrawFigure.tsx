import type { Money } from '@/lib/pocket/types'
import { figureWidthStyle, tokenWidth } from './figureWidth'
import { LargeMoney } from './LargeMoney'

/** Use the balance's dollars when they match, and the exact tokens otherwise. */
export function WithdrawFigure({
  money,
  token,
  size,
  label,
}: {
  money: Money | null
  token: string | null
  size: 'l' | 'xl'
  label?: string
}) {
  if (money || !token)
    return (
      <LargeMoney
        className="qt-pocket__withdraw-figure"
        value={money}
        size={size}
        label={label}
        unavailableText="Not available right now"
      />
    )
  return (
    <div className="qt-pocket__withdraw-figure">
      <p
        className="qt-pocket__token-figure"
        style={figureWidthStyle(tokenWidth(token))}
      >
        {token}
      </p>
      {label ? <span className="qt-money__label">{label}</span> : null}
    </div>
  )
}
