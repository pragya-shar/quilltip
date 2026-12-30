'use client'

import { useEffect, useState } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { api } from '@/lib/convex/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { money } from '@/lib/payments/money'
import { Button } from '@/system/components/Button'
import { MoneyFigure } from '@/system/components/MoneyFigure'

const WINDOWS = [
  { value: 'all', label: 'All time' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
] as const

type Window = (typeof WINDOWS)[number]['value']
const number = new Intl.NumberFormat('en')
const MINUTE_MS = 60_000

function currentHour() {
  return Math.floor(Date.now() / (60 * MINUTE_MS))
}

/**
 * The writer's own passages by what readers paid for them, the ten that
 * earned most, over all time or the last 7 or 30 days. Drawn and read only
 * while it is open under the article (`PassageHeat`). It counts more than the
 * list of tipped words: tips sent straight from a wallet, and tips from
 * earlier test periods.
 */
export function PassageRanks({ articleId }: { articleId: Id<'articles'> }) {
  const [timeRange, setTimeRange] = useState<Window>('all')
  const [asOfHour, setAsOfHour] = useState(currentHour)
  useEffect(() => {
    if (timeRange === 'all') return
    const update = () => setAsOfHour(currentHour())
    const timer = window.setInterval(update, MINUTE_MS)
    window.addEventListener('focus', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [timeRange])
  const stats = useSteadyQuery(
    api.highlightTips.getOwnArticlePassageStats,
    {
      articleId,
      window: timeRange,
      asOfHour: timeRange === 'all' ? 0 : asOfHour,
    },
    { lasting: 'throw' }
  )
  if (stats === null) return null

  const bound = stats?.complete === false
  const atLeast = bound ? 'At least ' : ''
  const max = stats?.topHighlights[0]?.totalAmountCents ?? 0
  return (
    <div className="qt-passage-ranks">
      <p>
        What readers paid for passages on Stellar testnet, before the fee. Tips
        sent straight from a wallet and tips from earlier test periods are
        counted here too.
      </p>
      <div
        className="qt-passage-ranks__windows"
        role="group"
        aria-label="Time range"
      >
        {WINDOWS.map(({ value, label }) => (
          <Button
            key={value}
            variant={value === timeRange ? 'secondary' : 'quiet'}
            aria-pressed={value === timeRange}
            onClick={() => {
              setAsOfHour(currentHour())
              setTimeRange(value)
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="qt-passage-ranks__results" aria-live="polite">
        {stats === undefined ? (
          <p>Loading passage tips…</p>
        ) : stats.totalTips === 0 ? (
          <p>
            {bound
              ? 'Some tips could not be counted.'
              : timeRange === 'all'
                ? 'No passage tips yet.'
                : 'No passage tips in this period.'}
          </p>
        ) : (
          <dl className="qt-passage-ranks__totals">
            <div>
              <dt>Total tipped</dt>
              <dd>
                {atLeast}
                <MoneyFigure size="s" value={money(stats.totalAmountCents)} />
              </dd>
            </div>
            <div>
              <dt>Tips</dt>
              <dd>
                {atLeast}
                {number.format(stats.totalTips)}
              </dd>
            </div>
          </dl>
        )}
      </div>
      {stats && stats.topHighlights.length > 0 ? (
        <ol className="qt-passage-ranks__list" aria-label="Top tipped passages">
          {stats.topHighlights.map((passage) => (
            <li key={passage.highlightId}>
              <blockquote>{passage.text}</blockquote>
              <p className="qt-passage-ranks__figures">
                <span>
                  {atLeast}
                  {number.format(passage.tipCount)}{' '}
                  {passage.tipCount === 1 ? 'tip' : 'tips'}
                </span>
                <strong>
                  {atLeast}
                  <MoneyFigure
                    size="s"
                    value={money(passage.totalAmountCents)}
                  />
                </strong>
              </p>
              <div aria-hidden="true" className="qt-passage-ranks__track">
                <span
                  style={{
                    width: `${max > 0 ? (100 * passage.totalAmountCents) / max : 0}%`,
                  }}
                />
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  )
}
