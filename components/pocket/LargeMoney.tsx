import type { ComponentProps } from 'react'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { figureWidthStyle, moneyWidth } from './figureWidth'

/** A dollar amount in the reading face, on one line in any font: its style
 * makes a long one smaller where its section or sheet is too narrow. */
export function LargeMoney(props: ComponentProps<typeof MoneyFigure>) {
  return (
    <span
      className="qt-pocket__large"
      style={figureWidthStyle(moneyWidth(props.value))}
    >
      <MoneyFigure {...props} />
    </span>
  )
}
