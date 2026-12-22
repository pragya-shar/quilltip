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
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { refusalFromTabError, type TabRefusal } from '@/lib/payments/failures'
import type { ProgressSource } from '@/lib/payments/ui-state'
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
import type { TabServices, TabTipHighlight } from '@/lib/tab-ui/types'
import { useTabServices } from './TabServicesContext'
import { useReaderTab, type ReaderTab } from './useReaderTab'

export type { TabTipAvailability }

export type EarlierTip = 'checking' | 'accepted' | 'closed' | 'unknown'

// A normal press refreshes at most once. Allow repeated recoveries, but
// never let an invalid chain poll forever or become a confirmed failure.
const MAX_EARLIER_REFRESHES = 4

/** A second page never signs to find out what happened. Follow only the
 * request the server named. If it cannot be read, point to Activity without
 * authorizing a retry. Unmount and account changes stop the observation. */
function useEarlierTip(
  outcome: TabTipOutcome | null,
  check: TabServices['checkEarlierTip']
): EarlierTip | null {
  const blocked =
    outcome?.kind === 'refused' &&
    (outcome.code === 'TAB_TIP_PENDING' ||
      outcome.code === 'TAB_FIRST_TIP_HELD')
      ? outcome
      : null
  const [answer, setAnswer] = useState<{
    press: TabTipOutcome
    state: EarlierTip
  } | null>(null)
  useEffect(() => {
    if (!blocked?.earlierRequestId) return
    const press = blocked
    let requestId: string = blocked.earlierRequestId
    const seen = new Set([requestId])
    let stopped = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      stopped = true
      clearTimeout(retry)
      clearTimeout(limit)
    }
    // Even a request that never answers must not leave the sheet checking.
    const limit = setTimeout(
      () => {
        stop()
        setAnswer({ press: blocked, state: 'unknown' })
      },
      6 * 60_000 + 1_000
    )
    let delay = 500
    async function read() {
      const state = await check(requestId).catch(() => 'unknown' as const)
      if (stopped) return
      if (typeof state === 'object') {
        const next = state.replacedByRequestId
        if (!next || seen.has(next) || seen.size > MAX_EARLIER_REFRESHES) {
          stop()
          setAnswer({ press, state: 'unknown' })
          return
        }
        seen.add(next)
        requestId = next
        // Keep the original timeout and backoff across all successors.
        void read()
        return
      }
      if (state === 'open') {
        retry = setTimeout(read, delay)
        delay = Math.min(10_000, delay * 2)
        return
      }
      stop()
      setAnswer({ press, state })
    }
    void read()
    return stop
  }, [blocked, check])
  if (!blocked) return null
  if (!blocked.earlierRequestId) return 'unknown'
  return answer?.press === blocked ? answer.state : 'checking'
}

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
   * did meanwhile. Two tabs of one reader each tip on their own press, as
   * designed (e2e/tab-ui-keys.spec.ts). */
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
      const { userId, address } = readerRef.current.access
      if (current.kind !== 'ready' || !userId || !address) return null
      const expectedReader = { userId, readerAddress: address }
      const keyId = current.keyId
      if (busy.current.has(address)) return null
      const setState = (next: TabTipState) => {
        if (run.current === mine) setStateNow(next)
      }
      busy.current.set(address, mine)
      try {
        return await tipOnce()
      } finally {
        if (busy.current.get(address) === mine) busy.current.delete(address)
      }

      async function tipOnce() {
        setState({ phase: 'running', step: 'preparing' })
        const signing = services.signingDeps(expectedReader.readerAddress)
        const outcome = await runTabTip(
          {
            prepareTip: (args) =>
              services.prepareTip({ ...args, expectedReader }),
            releasePrepare: services.releasePrepare,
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
  const earlier = useEarlierTip(outcome, services.checkEarlierTip)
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
    earlier,
    settledTxHash,
    progress,
    refusal,
    send,
    reset,
  }
}
