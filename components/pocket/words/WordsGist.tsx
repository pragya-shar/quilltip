import { MoneyFigure } from '@/system/components/MoneyFigure'
import { testAmount, type WordsFigure } from '@/lib/pocket/tippedWords'
import { tipsCount } from '../copy'
import { dollarsOf, STATE_NAMES } from './states'

/**
 * How many tips a line of words has, and while it is closed what they came
 * to: one figure where all of them are in one state, else only the names of
 * the states. Two states are never one figure, and money that may never come
 * is not shown as earned. The open line has every figure. While older tips
 * are not read, the count says so: it is no total then.
 */
export function WordsGist({
  figures,
  tips,
  newest,
  open,
}: {
  figures: readonly WordsFigure[]
  /** The tips these figures are from. */
  tips: number
  /** While older tips are not read: how many were. */
  newest: number | null
  open: boolean
}) {
  // One state's figure, and none that adds two assets.
  const only =
    figures.length === 1 && figures[0]!.kind !== 'waiting' ? figures[0]! : null
  const dollars = only && dollarsOf(only)
  const states = figures
    .map(({ kind }, i) => {
      const name = STATE_NAMES[kind]
      return i ? name[0]!.toLowerCase() + name.slice(1) : name
    })
    .join(', ')
  return (
    <p className="qt-words__gist">
      <span className="qt-words__count">
        {newest === null
          ? tipsCount(tips)
          : `${tips.toLocaleString('en-US')} of your newest ${tipsCount(newest)}`}
      </span>
      {open ? null : (
        <span className="qt-words__came">
          {dollars ? (
            <MoneyFigure value={dollars} size="s" />
          ) : only?.exact.length === 1 ? (
            <span className="qt-words__exact">
              {testAmount(only.exact[0]!)}
            </span>
          ) : null}
          <span>{states}</span>
        </span>
      )}
    </p>
  )
}
