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

/** The amount's parts as MoneyFigure draws them: the "≈" for a converted
 * value, by the figure's own rule (figureState), the sign, "$", the dollars
 * and any fraction. Null where the figure says "Balance": no amount. */
function plainAmount(available: MoneyValue | null) {
  const state = figureState(available, available ? 'ready' : 'unavailable')
  return state.kind === 'value' ? state.parts : null
}

/**
 * The balance in the dock, as the way to the balance sheet on a pushed
 * screen, where the bar is hidden: "≈ $18.40 ready to tip ›". Spoken "about
 * 18 dollars 40 ready to tip. Open balance". Hidden from 1024 px, where the
 * rail shows the balance. The "≈" comes from the figure's `converted`.
 * Until the figure's code is here, and for good if it does not load, the
 * line is drawn as plain text in the figure's own markup and classes
 * (system/components/money.css), with its words, so the full line takes its
 * place without a visible change, and the button opens the balance. Once the
 * full line is drawn it stays.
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
  const plain = code ? null : plainAmount(available)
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
          // The figure's markup at size "s" without its code: the same
          // classes draw it, and the caption's rules hide the words at large
          // text as they hide the figure's.
          <span
            className="qt-money qt-balance-caption__plain"
            data-size="s"
            data-tone="default"
            data-state={plain ? 'value' : 'unavailable'}
            data-under-dollar={plain?.whole === '0' || undefined}
          >
            {plain ? (
              <span className="qt-money__figure">
                {/* MoneyDigits' markup, without its change marker. */}
                <span aria-hidden="true" className="qt-money__digits">
                  {plain.approx ? (
                    <span className="qt-money__approx">≈</span>
                  ) : null}
                  {plain.sign ? (
                    <span className="qt-money__sign">{plain.sign}</span>
                  ) : null}
                  <span className="qt-money__symbol">{plain.symbol}</span>
                  <span className="qt-money__whole">{plain.whole}</span>
                  {plain.fraction ? (
                    <span className="qt-money__fraction">{plain.fraction}</span>
                  ) : null}
                </span>
              </span>
            ) : (
              <span className="qt-money__figure" data-unavailable="">
                <span className="qt-money__unavailable">Balance</span>
              </span>
            )}
            {available ? (
              <span className="qt-money__label">ready to tip</span>
            ) : null}
          </span>
        )}
        <span className="qt-balance-caption__more" aria-hidden="true">
          <Icon icon={ForwardIcon} size={16} />
        </span>
      </button>
    </div>
  )
}
