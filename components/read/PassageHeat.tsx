'use client'

import { useEffect, useState } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { api } from '@/lib/convex/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { money } from '@/lib/payments/money'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import './passageHeat.css'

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

export function PassageHeat({ articleId }: { articleId: Id<'articles'> }) {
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
    <section className="qt-passage-heat" aria-labelledby="passage-tips-heading">
      <Heading id="passage-tips-heading" level={2} variant="section">
        Passage tips
      </Heading>
      <div
        className="qt-passage-heat__windows"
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
      <div className="qt-passage-heat__results" aria-live="polite">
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
          <dl className="qt-passage-heat__totals">
            <div>
              <dt>Total tipped on testnet</dt>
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
            <div>
              <dt>Supporters</dt>
              <dd>
                {atLeast}
                {number.format(stats.uniqueTippers)}
              </dd>
            </div>
          </dl>
        )}
      </div>
      {stats && stats.topHighlights.length > 0 ? (
        <ol className="qt-passage-heat__list" aria-label="Top tipped passages">
          {stats.topHighlights.map((passage) => (
            <li key={passage.highlightId}>
              <blockquote>{passage.text}</blockquote>
              <p className="qt-passage-heat__figures">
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
              <div aria-hidden="true" className="qt-passage-heat__track">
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
    </section>
  )
}
