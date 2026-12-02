'use client'

/**
 * Quick tip from the tab: one hook for the tip UI (issue #448 mounts it).
 * It signs a voucher with this browser's session key, with no wallet
 * prompt, submits it, and follows the receipt from accepted to settled.
 *
 *   const tip = useTabTip({ articleId, highlight, recipientCount })
 *   tip.availability // can this reader tip from the tab here, and if not, why
 *   await tip.send(25) // US cents; Convex converts at its cached price
 *   tip.progress      // a `ProgressSource` for `TransactionProgress`
 *
 * The client never decides a tip is settled: the receipt status from
 * `tabActivity.getMyTabTips` does.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { refusalFromTabError, type TabRefusal } from '@/lib/payments/failures'
import type { ProgressSource } from '@/lib/payments/ui-state'
import { crossTabLockName, withCrossTabLock } from '@/lib/browser/crossTabLock'
import { commitAcceptedTip, signTabTip } from '@/lib/stellar/v2/tab'
import {
  tabTipAvailability,
  type TabTipAvailability,
} from '@/lib/tab-ui/tip-availability'
import {
  runTabTip,
  type TabTipOutcome,
  type TabTipStep,
} from '@/lib/tab-ui/tip-flow'
import type { TabTipHighlight } from '@/lib/tab-ui/types'
import { useTabServices } from './TabServicesContext'
import { useReaderTab, type ReaderTab } from './useReaderTab'

export type { TabTipAvailability }

function availabilityOf(
  reader: ReaderTab,
  target: Pick<TabTipTarget, 'recipientCount'>
): TabTipAvailability {
  return tabTipAvailability({
    status: reader.status,
    access: reader.access,
    device: reader.device.view,
    tab: reader.tab,
    settlement: reader.tabSettlement,
    recipientCount: target.recipientCount,
  })
}

export type TabTipTarget = {
  /** The article's Convex id. */
  articleId: string
  /** A highlight tip carries the passage. */
  highlight?: TabTipHighlight | null
  /**
   * Recipients Core pays for this article (`tipsV2.getTipEligibility`).
   * Tab tips pay one writer, so an article with co-author splits (more than
   * one recipient) cannot take them.
   */
  recipientCount?: number | null
}

export type TabTipState =
  | { phase: 'idle' }
  | { phase: 'running'; step: TabTipStep }
  | { phase: 'done'; outcome: TabTipOutcome }

export function useTabTip(target: TabTipTarget) {
  const services = useTabServices()
  const reader = useReaderTab(services)
  const availability = availabilityOf(reader, target)
  const [held, setStateNow] = useState<TabTipState>({ phase: 'idle' })
  /** One hold per reader, cleared only by the tip that set it: another
   * reader's never blocks, and a reader's own tip still in flight (hidden
   * while another reader was signed in) holds it, whatever other readers
   * did meanwhile. Across tabs, the lock in `send` does the same. */
  const busy = useRef(new Map<string, number>())
  const readerRef = useRef(reader)
  readerRef.current = reader
  // Another reader signed in: the earlier reader's tip shows nothing here,
  // and its later steps write nothing. The run number changes with the
  // committed state only; `run` follows it once committed. No reader for a
  // moment (the sign-in lapsing) hides the tip's state and keeps it.
  const address = reader.access.address
  const [owner, setOwner] = useState({ address, run: 0 })
  if (address !== null && address !== owner.address) {
    setOwner({ address, run: owner.run + 1 })
    setStateNow({ phase: 'idle' })
  }
  const shown = address !== null && address === owner.address
  const state: TabTipState = shown ? held : { phase: 'idle' }
  const run = useRef(owner.run)
  useLayoutEffect(() => {
    run.current = owner.run
  }, [owner.run])

  const send = useCallback(
    async (amountCents: number) => {
      const current = availabilityOf(readerRef.current, target)
      const mine = run.current
      const address = readerRef.current.access.address
      if (current.kind !== 'ready' || !address) return null
      const keyId = current.keyId
      if (busy.current.has(address)) return null
      const setState = (next: TabTipState) => {
        if (run.current === mine) setStateNow(next)
      }
      busy.current.set(address, mine)
      try {
        // One tip in flight per reader in this browser, across its tabs:
        // a second press, here or in another tab, sends nothing until the
        // first ends. Without a lock across tabs no tip is sent (quick
        // tips are off in such a browser).
        const locked = await withCrossTabLock(
          crossTabLockName(
            'tab-tip',
            services.config()?.tabContractId ?? '',
            address
          ),
          () => tipOnce(),
          { ifAvailable: true, locks: services.reservations().locks() }
        )
        return locked.ran ? locked.value : null
      } finally {
        if (busy.current.get(address) === mine) busy.current.delete(address)
      }

      async function tipOnce() {
        setState({ phase: 'running', step: 'preparing' })
        const signing = services.signingDeps(address!)
        const outcome = await runTabTip(
          {
            prepareTip: services.prepareTip,
            submitTip: services.submitTip,
            sign: (prepared) => signTabTip(prepared, signing),
            commit: async (accepted) => {
              await commitAcceptedTip(accepted, signing)
            },
            newRequestId: services.newRequestId,
            onStep: (step) => setState({ phase: 'running', step }),
          },
          {
            articleId: target.articleId,
            amountCents,
            keyId,
            highlight: target.highlight ?? null,
          }
        )
        setState({ phase: 'done', outcome })
        if (outcome.kind === 'stopped') void readerRef.current.device.refresh()
        return outcome
      }
    },
    [services, target]
  )

  const reset = useCallback(() => setStateNow({ phase: 'idle' }), [])

  const outcome = state.phase === 'done' ? state.outcome : null
  const receipt = useMemo(() => {
    if (outcome?.kind !== 'accepted') return null
    return (
      reader.activity?.tips.find((t) => t.receiptId === outcome.receiptId) ??
      null
    )
  }, [outcome, reader.activity])
  const receiptStatus =
    outcome?.kind === 'accepted' ? (receipt?.status ?? 'ACCEPTED') : null
  /** The settlement transaction, once the receipt settled. */
  const settledTxHash = receipt?.settledTxHash ?? null

  /** For `TransactionProgress`: one line while sending, then the receipt. */
  const progress = useMemo<ProgressSource | null>(() => {
    if (state.phase === 'running') return { clientStep: 'sending' }
    if (receiptStatus) return { tabTip: { status: receiptStatus } }
    return null
  }, [state.phase, receiptStatus])

  const refusal = useMemo<TabRefusal | null>(() => {
    if (outcome?.kind === 'refused') return refusalFromTabError(outcome.code)
    return null
  }, [outcome])

  return {
    reader,
    availability,
    state,
    outcome,
    receiptStatus,
    settledTxHash,
    progress,
    refusal,
    send,
    reset,
  }
}
