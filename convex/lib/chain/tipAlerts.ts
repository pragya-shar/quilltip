/**
 * Accepted tips that a person must look at: those the writer can soon lose,
 * and those the settler set aside. The health answer says whether there are
 * any (`chain/config:getChainConfig`), and `windowCounts:tips` counts them.
 *
 * It reads the stored rows, not what a run logged. So it also tells of a tip
 * that waits because the settler is off, stopped, or fails in every run.
 */
import type { Doc } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { readChainEnv } from './env'
import { EXPIRING_LEDGERS } from './settler'
import { DAY_LEDGERS, currentLedgerEstimate } from './tabLedger'
import { extraBalanceContracts } from './tokens'

/** `WITHDRAW_DELAY` of the Tab contract (contracts/tab/src/storage.rs). */
export const WITHDRAW_DELAY_LEDGERS = 3 * DAY_LEDGERS
/**
 * How long a tip that cannot wait may stay unpaid before it counts: about 15
 * minutes. The settler runs every minute and takes such a tip first, so one
 * that is only being paid raises no alarm.
 */
export const SETTLE_ALLOWANCE_LEDGERS = DAY_LEDGERS / 96
/** Pairs one read takes from each queue of a contract, the soonest window
 * ends first. */
export const TIP_ALERT_SCAN = 200

/** Numbers of pairs. One pair can be in more than one of the last three. */
export type TipAlerts = {
  /** Every pair with an accepted tip that is not paid. */
  unpaid: number
  /** Within 2 days of the end of their settle window, or past it. */
  ending: number
  /** Of a balance that is closing or closed. */
  closing: number
  /** Set aside: a confirmed settlement skipped them (`parked`). */
  setAside: number
  /** False: a read was cut short, or the ledger is unknown while tips wait. */
  complete: boolean
}

/**
 * Whether the tip for which the pair was set aside is still unpaid. A pair
 * that is back in the queue still counts, until it is paid. One that was paid
 * by other means keeps its mark, so a later tip of it does not count.
 */
function stillSetAside(v: Doc<'tabVouchers'>): boolean {
  if (!v.parked) return false
  return (
    v.settleQueue === 'blocked' || (v.oldestUnsettledAt ?? 0) <= v.parked.since
  )
}

/** Of the contracts the settler settles, in the current chain epoch. */
export async function tipAlerts(ctx: QueryCtx): Promise<TipAlerts> {
  const chain = readChainEnv()
  const { chainEpoch, tabContractId } = chain
  const found = { unpaid: 0, ending: 0, closing: 0, setAside: 0 }
  if (!tabContractId) return { ...found, complete: true }
  const others = extraBalanceContracts()
  let complete = others.valid

  const ledger = await currentLedgerEstimate(ctx, chain, Date.now()).catch(
    () => null
  )
  for (const contract of [tabContractId, ...others.contracts]) {
    for (const queue of ['ready', 'inflight', 'blocked'] as const) {
      const pairs = await ctx.db
        .query('tabVouchers')
        .withIndex('by_contract_settle_by', (q) =>
          q
            .eq('tabContractId', contract)
            .eq('chainEpoch', chainEpoch)
            .eq('settleQueue', queue)
        )
        .take(TIP_ALERT_SCAN + 1)
      if (pairs.length > TIP_ALERT_SCAN) complete = false
      found.unpaid += pairs.length
      found.setAside += pairs.filter(stillSetAside).length
      // A pair that waits for the reader's deposit has no one else to act.
      if (queue === 'blocked') continue
      for (const pair of pairs) {
        if (ledger === null) {
          complete = false
          break
        }
        if (
          pair.settleBy !== undefined &&
          pair.settleBy - ledger <= EXPIRING_LEDGERS - SETTLE_ALLOWANCE_LEDGERS
        ) {
          found.ending++
        }
        const account = await ctx.db.get(pair.tabAccountId)
        if (!account || account.status === 'OPEN') continue
        // No unlock ledger: the reader has taken the balance out.
        const started =
          (account.withdrawUnlockLedger ?? 0) - WITHDRAW_DELAY_LEDGERS
        if (ledger - started >= SETTLE_ALLOWANCE_LEDGERS) found.closing++
      }
    }
  }
  return { ...found, complete }
}

/** For the health answer: null when it cannot tell. */
export async function tipsNeedAttention(
  ctx: QueryCtx
): Promise<boolean | null> {
  try {
    const { ending, closing, setAside, complete } = await tipAlerts(ctx)
    if (ending || closing || setAside) return true
    return complete ? false : null
  } catch {
    return null
  }
}
