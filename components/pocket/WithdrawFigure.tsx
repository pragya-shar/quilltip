import { MoneyFigure } from '@/system/components/MoneyFigure'
import type { Money } from '@/lib/pocket/types'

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
      <MoneyFigure
        className="qt-pocket__withdraw-figure"
        value={money}
        size={size}
        label={label}
        unavailableText="Not available right now"
      />
    )
  return (
    <div className="qt-pocket__withdraw-figure">
      <p className="qt-pocket__token-figure">{token}</p>
      {label ? <span className="qt-money__label">{label}</span> : null}
    </div>
  )
}
