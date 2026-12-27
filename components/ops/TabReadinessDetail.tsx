'use client'

import { useEffect, useState } from 'react'
import { useVisibleQuery as useQuery } from '@/lib/convex/useQueryState'
import { api } from '@/convex/_generated/api'

/** What each cause means, for the operator; never a key or a secret. */
const CAUSE_TEXT: Record<string, string> = {
  settlement_off: 'SETTLEMENT_ENABLED is not true',
  config_missing:
    'Chain config for this Tab not loaded, or not read by the last two refreshes',
  paused: 'Tab contract paused',
  settler_unset: 'TAB_SETTLER_SECRET is not set',
  settler_malformed: 'TAB_SETTLER_SECRET does not parse',
  settler_not_listed: 'Settler key does not hold the settler role',
  acceptor_unset: 'TAB_ACCEPTOR_SECRET is not set',
  acceptor_malformed: 'TAB_ACCEPTOR_SECRET does not parse',
  acceptor_not_listed: 'Acceptor key is not a Tab acceptor key',
  token_mismatch: 'The Tab holds another token than TOKEN_CONTRACT_ID',
}

const RUNBOOK =
  'https://github.com/pragya-shar/QuillTip/blob/main/docs/operations/chain-runbook.md#tab-tips-not-ready'

/**
 * Tab tip readiness and, when not ready, each failing check (#692). Rows of
 * the `/ops/chain` details list. Operators only; the query returns null to
 * everyone else.
 */
export function TabReadinessDetail() {
  const readiness = useQuery(api.chain.tabReadiness.getTabReadiness, {})
  // The read has no clock; this page compares the stop time with its own.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [])
  if (!readiness) return null
  const stopsAt = readiness.tabStateStopsAt
  const stale = readiness.ready && stopsAt !== null && now > stopsAt
  return (
    <>
      <dt>Tab tips</dt>
      <dd>
        {readiness.ready && !stale ? (
          readiness.v2Enabled ? (
            'Ready'
          ) : (
            'Ready; CHAIN_V2_ENABLED is off'
          )
        ) : (
          <span className="ops-review-flag">
            Not ready
            {readiness.v2Enabled
              ? ': readers cannot open, top up or tip from a tab'
              : ''}
          </span>
        )}
      </dd>
      <dt>Tab state read</dt>
      <dd>
        {readiness.tabStateReadAt === null ? (
          'Never read whole'
        ) : stale ? (
          <span className="ops-review-flag">
            {new Date(readiness.tabStateReadAt).toISOString()}: too old, the
            server refuses tab tips, opening and top-ups{' '}
            <code>TAB_NOT_READY_STATE_STALE</code>
          </span>
        ) : readiness.ready ? (
          `${new Date(readiness.tabStateReadAt).toISOString()}; tab tips stop at ${new Date(stopsAt!).toISOString()} at the latest, unless a refresh reads the Tab`
        ) : (
          // Already stopped for a cause below: no stop time to promise.
          new Date(readiness.tabStateReadAt).toISOString()
        )}
      </dd>
      {readiness.causes.length > 0 ? (
        <>
          <dt>Not ready because</dt>
          <dd>
            <ul className="ops-readiness-causes">
              {readiness.causes.map((cause) => (
                <li key={cause}>
                  {CAUSE_TEXT[cause] ?? cause} <code>{cause}</code>
                </li>
              ))}
            </ul>
            <a href={RUNBOOK}>Runbook: tab tips not ready</a>
          </dd>
        </>
      ) : null}
    </>
  )
}
