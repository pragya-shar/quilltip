import { TestnetLabel, XlmAmount } from '@/components/payments'
import { COLLECT } from '@/lib/copy/tab'
import type { WaitingTabTip } from '@/lib/tab-ui/types'

const time = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * One waiting tab tip (#740): the article or passage, when, the writer's
 * share with "not paid yet" and the testnet label, and the state in words.
 */
export function WaitingTabTipRow({ tip }: { tip: WaitingTabTip }) {
  const short = tip.state === 'short'
  return (
    <div className="tab-tip-row">
      <div className="tab-tip-main">
        <p className="tab-tip-title">{tip.articleTitle ?? COLLECT.untitled}</p>
        {tip.passage ? (
          <p className="tab-waiting-passage">
            <span className="tab-waiting-tag">{COLLECT.passage}</span>{' '}
            <q>{tip.passage}</q>
          </p>
        ) : null}
        <p className="tab-tip-meta">
          <time dateTime={new Date(tip.acceptedAt).toISOString()}>
            {time.format(tip.acceptedAt)}
          </time>
        </p>
      </div>
      <div className="tab-tip-side">
        <p className="tab-tip-amount tab-waiting-amount">
          <XlmAmount amount={tip.share} />
          <span className="sr-only">, </span>
          <span className="tab-waiting-unpaid">{COLLECT.notPaidYet}</span>
          <span className="sr-only">, </span>
          <TestnetLabel />
        </p>
        <span
          className="pay-status"
          data-tone={short ? 'warning' : 'info'}
          data-state={short ? 'shortfall' : 'accepted'}
        >
          <span className="pay-status-dot" aria-hidden="true" />
          {short ? COLLECT.waitingShort : COLLECT.waitingSettling}
        </span>
      </div>
    </div>
  )
}
