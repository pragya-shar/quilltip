import type { Doc } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import type { ChainEnv } from './env'

/** Sampled claim simulation: 8,156 stroops, with 11,844 stroops of margin. */
export const CLAIM_ENVELOPE_CEILING = BigInt(20_000)
export const CLAIM_INCLUSION_FEE = '1000'
export const CLAIM_ENVELOPE_SECONDS = 60
/** Leave a ledger's worth of time for authorization and submission. */
export const CLAIM_SEND_MARGIN_SECONDS = 5
export const CLAIM_QUEUE_MS = 5 * 60_000

export function withdrawalEnabled(env = process.env): boolean {
  return (
    env.TAB_WITHDRAW_ENABLED?.trim() === 'true' &&
    env.SETTLEMENT_ENABLED?.trim() === 'true'
  )
}

export type Withdrawal = Doc<'tabWithdrawals'>
export type WithdrawalAllowance = Doc<'tabWithdrawalAllowance'>

export function matchesWithdrawalChain(
  job: Withdrawal,
  chain: ChainEnv
): boolean {
  return (
    job.network === chain.network &&
    job.chainEpoch === chain.chainEpoch &&
    job.tabContractId === chain.tabContractId &&
    job.token === chain.tokenContractId
  )
}

export async function openWithdrawal(
  ctx: QueryCtx,
  network: ChainEnv['network'],
  source: string
): Promise<Withdrawal | null> {
  return ctx.db
    .query('tabWithdrawals')
    .withIndex('by_source_open', (q) =>
      q.eq('network', network).eq('source', source).eq('sequenceOpen', true)
    )
    .unique()
}

export function withdrawalOpenFor(
  allowance: WithdrawalAllowance | null,
  userId: Withdrawal['userId']
): boolean {
  return (
    !!allowance &&
    allowance.used < allowance.granted &&
    (!allowance.userId || allowance.userId === userId)
  )
}
