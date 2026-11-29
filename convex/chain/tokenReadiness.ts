/**
 * Readiness per token (`readinessByToken`), from the per-contract states the
 * config refresh stores (`tabContractStates`). Operators and the command line
 * only; nothing on the tip path reads it yet: today's tips use the single
 * contract's readiness (`chain/tabReadiness`).
 */
import { getAuthUserId } from '@convex-dev/auth/server'
import { internalQuery, query, type QueryCtx } from '../_generated/server'
import { readChainEnv } from '../lib/chain/env'
import {
  readinessByToken,
  type TokenReadiness,
} from '../lib/chain/tokenTabState'
import { opsUserIds } from './indexer'

/** More balance contracts than any deployment lists. */
const MAX_CONTRACTS = 50

async function detail(
  ctx: QueryCtx
): Promise<{ tokens: TokenReadiness[]; settingsValid: boolean }> {
  const chain = readChainEnv()
  const states = await ctx.db
    .query('tabContractStates')
    .withIndex('by_contract', (q) => q.eq('network', chain.network))
    .take(MAX_CONTRACTS)
  try {
    return {
      tokens: readinessByToken(process.env, states),
      settingsValid: true,
    }
  } catch {
    // Settings that disagree with themselves: no token is ready.
    return { tokens: [], settingsValid: false }
  }
}

/** For the refresh's log lines and the command line. */
export const read = internalQuery({
  args: {},
  handler: async (ctx) => detail(ctx),
})

/** Null unless the user is in `OPS_USER_IDS`. */
export const getTokenReadiness = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId || !opsUserIds().has(userId)) return null
    return detail(ctx)
  },
})
