'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Check } from 'lucide-react'
import { PaymentNotice } from '@/components/payments'
import { TAB_ACTIONS, TAB_CLOSE } from '@/lib/copy/tab'
import {
  closeUnlockEstimate,
  type TabStatusView,
} from '@/lib/tab-ui/tab-status'
import type { LedgerClock } from '@/lib/tab-ui/types'

type TabCloseSectionProps = {
  status: Extract<TabStatusView, { kind: 'open' | 'closing' }>
  /** What a withdrawal pays and what stays (`tabWithdrawal`). */
  withdrawal: { amount: string; stays: string } | null
  clock: LedgerClock | null
  busy: boolean
  onClose: () => void
  onWithdraw: () => void
}

/**
 * Close the tab and withdraw (05-flows-and-admin.md, section 5.9). Before
 * the reader commits, it states the waiting period and the date it ends,
 * estimated from ledgers and labelled as an estimate.
 */
export function TabCloseSection({
  status,
  withdrawal,
  clock,
  busy,
  onClose,
  onWithdraw,
}: TabCloseSectionProps) {
  const [confirming, setConfirming] = useState(false)
  const confirmRef = useRef<HTMLHeadingElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  // Escape in the confirmation keeps the tab open.
  useEffect(() => {
    const panel = panelRef.current
    if (!confirming || !panel) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConfirming(false)
    }
    panel.addEventListener('keydown', onKey)
    return () => panel.removeEventListener('keydown', onKey)
  }, [confirming])
  const opened = useRef(false)
  useEffect(() => {
    if (confirming) {
      opened.current = true
      confirmRef.current?.focus()
    } else if (opened.current) {
      // Back from the confirmation: focus returns to "Close tab".
      opened.current = false
      closeRef.current?.focus()
    }
  }, [confirming])

  if (status.kind === 'open') {
    const estimate = closeUnlockEstimate(clock)
    return (
      <section className="tab-section" aria-labelledby="tab-close-title">
        <header>
          <h2 id="tab-close-title" className="tab-section-title">
            {TAB_CLOSE.heading}
          </h2>
          <p>{TAB_CLOSE.intro}</p>
        </header>
        {confirming ? (
          <div
            className="tab-form"
            ref={panelRef}
            role="group"
            aria-labelledby="tab-close-confirm"
          >
            <h3
              id="tab-close-confirm"
              ref={confirmRef}
              tabIndex={-1}
              className="tab-form-title"
            >
              {TAB_CLOSE.confirmTitle}
            </h3>
            <p>{TAB_CLOSE.confirmDetail(estimate?.day ?? null)}</p>
            <p className="tab-subtle">{TAB_CLOSE.estimate}</p>
            <div className="tab-actions">
              <button
                type="button"
                className="tab-primary"
                disabled={busy}
                onClick={() => {
                  // The payment view takes focus from here, not "Close tab".
                  opened.current = false
                  setConfirming(false)
                  onClose()
                }}
              >
                {TAB_ACTIONS.confirmClose}
              </button>
              <button
                type="button"
                className="tab-secondary"
                onClick={() => setConfirming(false)}
              >
                {TAB_ACTIONS.keepOpen}
              </button>
            </div>
          </div>
        ) : (
          <div className="tab-actions">
            <button
              ref={closeRef}
              type="button"
              className="tab-secondary"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              {TAB_ACTIONS.closeTab}
            </button>
          </div>
        )}
      </section>
    )
  }

  const nothingOwn = withdrawal?.amount === '0'
  return (
    <section className="tab-section" aria-labelledby="tab-close-title">
      <header>
        <h2 id="tab-close-title" className="tab-section-title">
          {TAB_CLOSE.heading}
        </h2>
      </header>
      <ol className="tab-timeline" aria-label={TAB_CLOSE.timelineLabel}>
        <li data-done="">
          <span className="tab-timeline-mark" aria-hidden="true">
            <Check />
          </span>
          <div>
            <strong>{TAB_CLOSE.started}</strong>
          </div>
        </li>
        <li {...(status.ready ? { 'data-done': '' } : {})}>
          <span className="tab-timeline-mark" aria-hidden="true">
            {status.ready ? <Check /> : null}
          </span>
          <div>
            <strong>
              {status.ready
                ? nothingOwn
                  ? TAB_CLOSE.unlocked
                  : TAB_CLOSE.ready
                : status.overdue
                  ? TAB_CLOSE.unlocksSoon
                  : TAB_CLOSE.unlocks(status.unlocksAround)}
            </strong>
            {status.ready ? null : (
              <p className="tab-subtle">{TAB_CLOSE.estimate}</p>
            )}
          </div>
        </li>
      </ol>
      {status.ready ? (
        !nothingOwn ? (
          <PaymentNotice
            kind="withdrawal-ready"
            amount={withdrawal?.amount}
            action={busy ? undefined : { onClick: onWithdraw }}
          />
        ) : withdrawal.stays !== '0' ? (
          <p className="tab-subtle">
            {TAB_CLOSE.practiceOnly} <Link href="/pocket">Pocket</Link>.
          </p>
        ) : (
          <p className="tab-subtle">{TAB_CLOSE.nothingLeft}</p>
        )
      ) : (
        // The balance note and the timeline carry the date: the notice
        // keeps what they do not say (#671).
        <PaymentNotice kind="withdrawal-pending" />
      )}
    </section>
  )
}
