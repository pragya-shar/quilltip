'use client'

import './balanceCaption.css'
import { useEffect, useState } from 'react'
import { Icon } from '@/system/components/Icon'
import { ForwardIcon } from '@/system/icons'
import { sheetStack } from '@/shell/sheetStack'
import { figureState, type MoneyValue } from '@/system/money/figure'

/** The figure's code: the part the balance item loads once the person is
 * signed in (shell/balanceFigure.ts), never with the page. Only a
 * signed-in reader with a balance reading draws this caption. Kept here
 * once loaded, so a later caption draws the full line at once. */
type Figure = typeof import('@/shell/balanceFigure')
let figure: Figure | null = null

/** The amount as MoneyFigure draws it, as plain text: "≈$18.40" for a
 * converted value, by the figure's own rule (figureState), and the
 * figure's "Balance" when there is no amount to show. */
function plainAmount(available: MoneyValue | null): string {
  const state = figureState(available, available ? 'ready' : 'unavailable')
  if (state.kind !== 'value') return 'Balance'
  const { approx, sign, symbol, whole, fraction } = state.parts
  return `${approx ? '≈' : ''}${sign}${symbol}${whole}${fraction}`
}

/**
 * The balance in the dock, as the way to the balance sheet on a pushed
 * screen, where the bar is hidden: "≈ $18.40 ready to tip ›". Spoken "about
 * 18 dollars 40 ready to tip. Open balance". Hidden from 1024 px, where the
 * rail shows the balance. The "≈" comes from the figure's `converted`.
 * Until the figure's code is here, and for good if it does not load, the
 * amount shows as plain text in the same place ("≈$18.40"), and the button
 * opens the balance. Once the full line is drawn it stays.
 */
export function BalanceCaption({
  available,
}: {
  available: MoneyValue | null
}) {
  const [code, setCode] = useState(figure)
  useEffect(() => {
    if (code) return
    let live = true
    import('@/shell/balanceFigure').then(
      (loaded) => {
        figure = loaded
        if (live) setCode(loaded)
      },
      // The plain amount stays; the button still opens the balance.
      () => {}
    )
    return () => {
      live = false
    }
  }, [code])
  return (
    <div className="qt-balance-caption">
      <button
        type="button"
        className="qt-balance-caption__open"
        aria-label={
          available
            ? `${available.spoken ?? available.display} ready to tip. Open balance`
            : 'Balance. Open balance'
        }
        onClick={() => sheetStack.open('pocket')}
      >
        {code ? (
          <code.MoneyFigure
            size="s"
            value={available}
            status={available ? 'ready' : 'unavailable'}
            label={available ? 'ready to tip' : undefined}
            unavailableText="Balance"
          />
        ) : (
          <span className="qt-balance-caption__plain">
            {plainAmount(available)}
          </span>
        )}
        <span className="qt-balance-caption__more" aria-hidden="true">
          <Icon icon={ForwardIcon} size={16} />
        </span>
      </button>
    </div>
  )
}
