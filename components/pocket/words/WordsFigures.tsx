import { MoneyFigure } from '@/system/components/MoneyFigure'
import { money } from '@/lib/payments/money'
import {
  testAmount,
  type FigureKind,
  type WordsFigure,
} from '@/lib/pocket/tippedWords'
import { tipsCount } from '../copy'

/** As Pocket and the receipts name them. */
const NAMES: Record<FigureKind, string> = {
  arrived: 'Arrived',
  either: 'Arrived or paid to you',
  paid: 'Paid to you',
  coming: 'On its way',
  waiting: 'Waiting for balance',
}

/**
 * What the tips for one line of words earned: each state's figure by itself,
 * in dollars as they were at the time and exactly in test money, and how many
 * tips they are from. While older tips are not read, that says so beside the
 * figures: they are no total then.
 */
export function WordsFigures({
  figures,
  tips,
  newest,
}: {
  figures: readonly WordsFigure[]
  /** The tips these figures are from. */
  tips: number
  /** While older tips are not read: how many were. */
  newest: number | null
}) {
  return (
    <div className="qt-words__earned">
      <dl className="qt-words__figures">
        {figures.map(({ kind, cents, exact }) => {
          const dollars = money(cents)
          return (
            <div key={kind} data-kind={kind}>
              <dt>{NAMES[kind]}</dt>
              <dd>
                {/* A share too small for a dollar figure has only its exact
                    one, never a rounded zero. */}
                {Number(dollars.display.replace(/[$,]/g, '')) > 0 ? (
                  <MoneyFigure value={dollars} size="s" />
                ) : null}
                {exact.map((amount) => (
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
      <p className="qt-words__from">
        {newest === null
          ? `From ${tipsCount(tips)}`
          : `From ${tips.toLocaleString('en-US')} of your newest ${tipsCount(newest)}`}
      </p>
    </div>
  )
}
