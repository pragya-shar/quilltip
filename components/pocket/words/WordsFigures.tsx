import { MoneyFigure } from '@/system/components/MoneyFigure'
import { testAmount, type WordsFigure } from '@/lib/pocket/tippedWords'
import { dollarsOf, STATE_NAMES } from './states'

/**
 * What the tips for one line of words earned: the figure of each state, and
 * of each asset in it, by itself, in dollars as they were at the time and
 * exactly in test money. Until every tip is read, each is the least it can
 * be.
 */
export function WordsFigures({
  figures,
  atLeast,
}: {
  figures: readonly WordsFigure[]
  /** Older tips are not read yet. */
  atLeast: boolean
}) {
  return (
    <dl className="qt-words__figures">
      {figures.map((figure) => {
        const { kind, token } = figure
        const dollars = dollarsOf(figure)
        return (
          <div key={`${kind} ${token}`} data-kind={kind}>
            <dt>
              {atLeast ? `${STATE_NAMES[kind]}, at least` : STATE_NAMES[kind]}
            </dt>
            <dd>
              {dollars ? <MoneyFigure value={dollars} size="s" /> : null}
              <span className="qt-words__exact">{testAmount(figure)}</span>
            </dd>
          </div>
        )
      })}
    </dl>
  )
}
