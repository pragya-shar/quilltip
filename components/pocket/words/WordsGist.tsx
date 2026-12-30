import { MoneyFigure } from '@/system/components/MoneyFigure'
import { testAmount, type WordsFigure } from '@/lib/pocket/tippedWords'
import { tipsCount } from '../copy'
import { dollarsOf, STATE_NAMES } from './states'

/**
 * How many tips a line of words has, and while it is closed what they came
 * to: one figure where all of them are in one state and of one asset, else
 * only the names of the states. Money that may never come is not shown as
 * earned. The open line has every figure. While older tips are not read, the
 * count and the figure say so: more can only add to them.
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
  const only =
    figures.length === 1 && figures[0]!.kind !== 'waiting' ? figures[0]! : null
  const dollars = only && dollarsOf(only)
  const states = [...new Set(figures.map(({ kind }) => kind))]
    .map((kind, i) => {
      const name = STATE_NAMES[kind]
      return i ? name[0]!.toLowerCase() + name.slice(1) : name
    })
    .join(', ')
  return (
    <p className="qt-words__gist">
      <span className="qt-words__count">
        {newest === null
          ? tipsCount(tips)
          : `${tipsCount(tips)} among your newest ${newest.toLocaleString('en-US')}`}
      </span>
      {open ? null : (
        <span className="qt-words__came">
          {only && newest !== null ? <span>At least</span> : null}
          {dollars ? (
            <MoneyFigure value={dollars} size="s" />
          ) : only ? (
            <span className="qt-words__exact">{testAmount(only)}</span>
          ) : null}
          <span>{states}</span>
        </span>
      )}
    </p>
  )
}
