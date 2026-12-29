import { MoneyFigure } from '@/system/components/MoneyFigure'
import { testAmount, type WordsFigure } from '@/lib/pocket/tippedWords'
import { dollarsOf, STATE_NAMES } from './states'

/**
 * What the tips for one line of words earned: each state's figure by itself,
 * in dollars as they were at the time and exactly in test money.
 */
export function WordsFigures({ figures }: { figures: readonly WordsFigure[] }) {
  return (
    <dl className="qt-words__figures">
      {figures.map((figure) => {
        const dollars = dollarsOf(figure)
        return (
          <div key={figure.kind} data-kind={figure.kind}>
            <dt>{STATE_NAMES[figure.kind]}</dt>
            <dd>
              {dollars ? <MoneyFigure value={dollars} size="s" /> : null}
              {figure.exact.map((amount) => (
                <span
                  key={amount.token ?? 'unnamed'}
                  className="qt-words__exact"
                >
                  {testAmount(amount)}
                </span>
              ))}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}
