'use client'

import { useId } from 'react'
import type { MoneyValue } from '../money/figure'
import { labelAmount } from '../money/tip'

/**
 * The quick amounts, all in view beside the tip button: one tap chooses and
 * never sends. A native radio group, so the arrow keys move in it and no
 * code here handles a key. When the amount the button states is none of
 * these (a balance under $1), none is chosen and the button still says it.
 */
export function AmountPicks({
  picks,
  value,
  disabled,
  onChange,
}: {
  picks: readonly MoneyValue[]
  value: MoneyValue | null
  disabled: boolean
  onChange: (cents: number) => void
}) {
  const name = useId()
  const at = picks.findIndex((pick) => pick.cents === value?.cents)
  return (
    <fieldset
      className="qt-tip__picks"
      disabled={disabled}
      data-cents={picks.some(({ cents }) => cents % 100) || undefined}
      style={
        { '--qt-picks': picks.length, '--qt-pick': at } as React.CSSProperties
      }
    >
      <legend className="qt-visually-hidden">Amount</legend>
      {at < 0 ? null : <span className="qt-tip__thumb" aria-hidden="true" />}
      {picks.map((pick) => (
        <label key={pick.cents}>
          <input
            type="radio"
            name={name}
            className="qt-visually-hidden"
            // The money layer's own words. The figure's code, which can work
            // them out, stays out of a page's first load.
            aria-label={pick.spoken ?? pick.display}
            checked={pick.cents === value?.cents}
            onChange={() => onChange(pick.cents)}
          />
          {labelAmount(pick)}
        </label>
      ))}
    </fieldset>
  )
}
