import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { TipController } from '@/hooks/read/payments'
import { paymentsStore } from '@/lib/payments/store'
import { tipStops } from './tipStops'

/** The server's refusal of a tip over today's limit. */
const DAILY_LIMIT = 'TAB_DAILY_LIMIT'

/** Today, as the server counts a day for its limit (UTC): what a reader
 * over that limit is stopped under (`tipStops`), until it ends. */
const today = () => `day:${new Date().toISOString().slice(0, 10)}`

/**
 * The controller once today's limit was met: its refusal says it first, and
 * from then on no tip from the balance is offered, on any article, until the
 * day ends (`blocked: 'daily'`), so the same refusal is not met again. Loads
 * with the money layer: no limit is known before it.
 */
export function useDayLimit(tip: TipController): TipController {
  const met = tip.state.phase === 'failed' && tip.state.code === DAILY_LIMIT
  useEffect(() => {
    if (met) tipStops.stop(paymentsStore.get().session, today())
  }, [met])
  const spent = useSyncExternalStore(
    tipStops.subscribe,
    () => tipStops.has(today()),
    () => false
  )
  const over = spent && tip.state.phase !== 'failed'
  return useMemo(() => (over ? { ...tip, blocked: 'daily' } : tip), [over, tip])
}
