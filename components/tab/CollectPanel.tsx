'use client'

import { useEffect, useState } from 'react'
import {
  PaymentNotice,
  TestnetLabel,
  WalletGate,
  XlmAmount,
} from '@/components/payments'
import { useTabServices } from '@/hooks/tab/TabServicesContext'
import { useDeviceKey } from '@/hooks/tab/useDeviceKey'
import { useTabOperation } from '@/hooks/tab/useTabOperation'
import { COLLECT, TAB_SETTLEMENT } from '@/lib/copy/tab'
import { formatXlm } from '@/lib/payments/format'
import { isPositive } from '@/lib/tab-ui/amounts'
import { collectIsDelayed } from '@/lib/tab-ui/tab-status'
import { TabOperationProgress } from './TabOperationProgress'
import { TabSkeleton } from './TabSkeleton'

/** How often the claimable amount is re-read from the Tab contract. */
const CLAIMABLE_REFRESH_MS = 30_000

/**
 * The writer's tab earnings (05-flows-and-admin.md, section 5.8): what can
 * be collected now (`claimable` on the Tab contract), what still waits for
 * settlement, and the settled gross, platform fee and the writer's share from
 * indexed `TabSettled` events. Collecting is one wallet approval
 * (`Tab.claim`); it stays open under a pause (I-27).
 */
export function CollectPanel() {
  const services = useTabServices()
  const access = services.useWalletAccess()
  const address = access.address
  const result = services.useMyTabEarnings()
  // During a wallet change the previous subscription may still have a value.
  const earnings =
    result && result.writerAddress !== address ? undefined : result
  const config = services.config()
  const matchesContract =
    !!config?.tabContractId && config.tabContractId === earnings?.tabContractId
  const device = useDeviceKey(services, null, null, null)
  const op = useTabOperation({
    surface: 'writer',
    services,
    // Withhold retries too if the last wallet or contract no longer matches.
    address: matchesContract ? address : null,
    gate: access.gate,
    tab: null,
    earnings,
    device,
  })
  // An amount belongs to the account, wallet and contract we read. Invalidate
  // it immediately when the indexer sees a collection, even on the same wallet.
  const key =
    address && earnings && matchesContract
      ? JSON.stringify([
          access.userId,
          address,
          config.networkPassphrase,
          earnings.tabContractId,
          earnings.tokenContractId,
          earnings.collected,
        ])
      : null
  const [balance, setBalance] = useState<{
    key: string | null
    amount?: string | null
  }>({ key })
  if (key !== balance.key) setBalance({ key })
  const claimable = key && balance.key === key ? balance.amount : undefined
  useEffect(() => {
    if (!address || !key) return
    let request = 0
    let deadline: ReturnType<typeof setTimeout>
    const read = () => {
      const current = ++request
      const finish = (amount: string | null) => {
        if (request !== current) return
        request++
        clearTimeout(deadline)
        setBalance({ key, amount })
      }
      // A failed or stalled read is unknown, never a zero balance.
      deadline = setTimeout(() => finish(null), CLAIMABLE_REFRESH_MS / 2)
      void Promise.resolve()
        .then(() => services.claimable(address))
        .then((amount) =>
          finish(
            typeof amount === 'string' && /^\d+$/.test(amount) ? amount : null
          )
        )
        .catch(() => finish(null))
    }
    read()
    const timer = setInterval(read, CLAIMABLE_REFRESH_MS)
    return () => {
      request++
      clearTimeout(deadline)
      clearInterval(timer)
    }
  }, [services, address, key])

  const heading = (
    <header>
      <h2 id="collect-title" className="tab-section-title">
        {COLLECT.heading}
      </h2>
      <p>{COLLECT.intro}</p>
    </header>
  )

  if (access.gate.kind === 'checking' || (address && earnings === undefined)) {
    return (
      <section className="tab-section" aria-labelledby="collect-title">
        {heading}
        <TabSkeleton lines={3} />
      </section>
    )
  }
  if (!address || !earnings) {
    return (
      <section className="tab-section" aria-labelledby="collect-title">
        {heading}
        <WalletGate
          state={
            access.gate.kind === 'signed-out'
              ? access.gate
              : {
                  kind: 'unverified',
                  ...(access.gate.kind === 'unverified' && access.gate.address
                    ? { address: access.gate.address }
                    : {}),
                }
          }
          onSignIn={access.onSignIn}
          verifyHref={access.verifyHref}
        >
          {null}
        </WalletGate>
      </section>
    )
  }

  const complete = !earnings.incomplete
  const canCollect = isPositive(claimable)
  // With no records on this wallet, wait for the contract before drawing
  // any figures. An unavailable contract is never evidence of a zero.
  const noRecords = complete && earnings.pairs === 0
  const nothingYet = noRecords && claimable != null && !canCollect
  const showFigures = !noRecords || canCollect
  const hasHistory = isPositive(earnings.collected)
  const delayed = complete && collectIsDelayed(earnings, services.now())
  const running = op.view.kind !== 'idle'

  return (
    <section className="tab-section" aria-labelledby="collect-title">
      {heading}
      {!earnings.settlementEnabled && showFigures ? (
        <PaymentNotice
          kind="refused"
          copy={{
            title: TAB_SETTLEMENT.offWriterTitle,
            detail: TAB_SETTLEMENT.offWriter,
          }}
        />
      ) : delayed ? (
        <PaymentNotice kind="settlement-delayed" audience="writer" />
      ) : null}
      {nothingYet ? (
        <p className="tab-subtle">{COLLECT.none}</p>
      ) : showFigures ? (
        <>
          <dl className="tab-figures" data-columns={complete ? '2' : '1'}>
            <div className="tab-figure" data-primary="">
              <dt>{COLLECT.ready}</dt>
              <dd>
                {claimable == null ? '–' : <XlmAmount amount={claimable} />}
                <span className="tab-figure-note">{COLLECT.readyNote}</span>
              </dd>
            </div>
            {complete ? (
              <div className="tab-figure">
                <dt>{COLLECT.waiting}</dt>
                <dd>
                  <XlmAmount amount={earnings.pendingNet} />
                  <span className="tab-figure-note">{COLLECT.waitingNote}</span>
                </dd>
              </div>
            ) : null}
          </dl>
          {complete ? (
            <>
              <dl className="tab-breakdown" aria-label={COLLECT.breakdownLabel}>
                <div>
                  <dt>{COLLECT.settledGross}</dt>
                  <dd>
                    <XlmAmount amount={earnings.settledGross} />
                  </dd>
                </div>
                <div>
                  <dt>{COLLECT.fee}</dt>
                  <dd>
                    <XlmAmount amount={earnings.fee} />
                  </dd>
                </div>
                <div>
                  <dt>{COLLECT.net}</dt>
                  <dd>
                    <XlmAmount amount={earnings.earnedNet} />
                  </dd>
                </div>
              </dl>
              <p className="tab-subtle">{COLLECT.feeExplainer}</p>

              {earnings.shortfallPairs > 0 ? (
                <p className="tab-subtle">
                  {COLLECT.shortfall(formatXlm(earnings.shortfallNet))}
                </p>
              ) : null}
              {earnings.unpaidPairs > 0 ? (
                <p className="tab-subtle">{COLLECT.unpaid}</p>
              ) : null}
            </>
          ) : (
            <p className="tab-subtle" role="status">
              {COLLECT.incomplete}
            </p>
          )}
        </>
      ) : null}
      {earnings.tokenContractId && (showFigures || hasHistory) ? (
        <dl className="tab-breakdown" aria-label={COLLECT.history}>
          <div>
            <dt>{COLLECT.collected}</dt>
            <dd>
              <XlmAmount amount={earnings.collected} />
            </dd>
          </div>
        </dl>
      ) : null}
      {showFigures || hasHistory ? <TestnetLabel /> : null}
      {op.view.kind !== 'idle' ? (
        <TabOperationProgress
          view={op.view}
          onRetry={op.retry}
          onDone={op.reset}
          audience="writer"
          resultPlace="your wallet"
        />
      ) : null}
      {!running && !nothingYet ? (
        canCollect ? (
          <WalletGate
            state={access.gate}
            onSignIn={access.onSignIn}
            onInstall={access.onInstall}
            onConnect={access.onConnect}
            onRecheck={access.onRecheck}
            verifyHref={access.verifyHref}
          >
            <div className="tab-actions">
              <button
                type="button"
                className="tab-primary"
                onClick={() => void op.start({ flow: 'collect' })}
              >
                {COLLECT.collect(formatXlm(claimable!))}
              </button>
            </div>
          </WalletGate>
        ) : (
          <p className="tab-subtle" role="status">
            {!config?.tabContractId || !earnings.tabContractId
              ? COLLECT.unconfigured
              : !matchesContract
                ? COLLECT.networkChanged
                : claimable === undefined
                  ? COLLECT.checking
                  : claimable === null
                    ? COLLECT.unavailable
                    : COLLECT.nothing}
          </p>
        )
      ) : null}
    </section>
  )
}
