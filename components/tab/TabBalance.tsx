import { TestnetLabel, XlmAmount } from '@/components/payments'
import { TAB_BALANCE } from '@/lib/copy/tab'
import type { TabBalances } from '@/lib/tab-ui/tab-status'

/**
 * The three tab figures, from indexed chain values. While the tab is
 * closing, the free figure is what comes back, not what quick tips can use,
 * and its note says when it unlocks and what to do then (#671). Practice
 * money does not come back, so with any in it, or perhaps in it, the label
 * says only where the money is.
 */
export function TabBalance({
  balances,
  closing = null,
}: {
  balances: TabBalances
  closing?: {
    unlocksAround: string | null
    ready: boolean
    overdue: boolean
    /** Practice money stays in the tab, or may (`tabWithdrawal`). */
    practiceStays: boolean
    /** Nothing in the tab goes to the wallet. */
    nothingOwn: boolean
  } | null
}) {
  return (
    <section className="tab-section" aria-labelledby="tab-balance-title">
      <h2 id="tab-balance-title" className="sr-only">
        {TAB_BALANCE.heading}
      </h2>
      <dl className="tab-figures">
        <div
          className="tab-figure"
          data-primary={closing ? undefined : ''}
          data-closing={closing ? true : undefined}
        >
          <dt>
            {!closing
              ? TAB_BALANCE.free
              : closing.practiceStays
                ? TAB_BALANCE.closingFreePractice
                : TAB_BALANCE.closingFree}
          </dt>
          <dd>
            <XlmAmount amount={balances.free} />
            <span className="tab-figure-note">
              {closing
                ? TAB_BALANCE.closingFreeNote(
                    closing.unlocksAround,
                    closing.ready,
                    closing.overdue,
                    closing.nothingOwn
                  )
                : TAB_BALANCE.freeNote}
            </span>
          </dd>
        </div>
        <div className="tab-figure">
          <dt>{TAB_BALANCE.settling}</dt>
          <dd>
            <XlmAmount amount={balances.committed} />
            <span className="tab-figure-note">{TAB_BALANCE.settlingNote}</span>
          </dd>
        </div>
        <div className="tab-figure">
          <dt>{TAB_BALANCE.confirmed}</dt>
          <dd>
            <XlmAmount amount={balances.confirmed} />
            <span className="tab-figure-note">{TAB_BALANCE.confirmedNote}</span>
          </dd>
        </div>
      </dl>
      <TestnetLabel detail />
    </section>
  )
}
