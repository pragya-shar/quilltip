/**
 * Readiness per token (`readinessByToken`), from the per-contract states the
 * config refresh stores (`tabContractStates`). Operators and the command line
 * only; nothing on the tip path reads it yet: today's tips use the single
 * contract's readiness (`chain/tabReadiness`).
 */
import { getAuthUserId } from '@convex-dev/auth/server'
import { internalQuery, query, type QueryCtx } from '../_generated/server'
import { readChainEnv } from '../lib/chain/env'
import { heldDeploymentTokens, type HeldToken } from '../lib/chain/tokens'
import {
  readinessByToken,
  type TabContractState,
  type TokenReadiness,
} from '../lib/chain/tokenTabState'
import { opsUserIds } from './indexer'

async function detail(
  ctx: QueryCtx
): Promise<{ tokens: TokenReadiness[]; settingsValid: boolean }> {
  const chain = readChainEnv()
  let held: HeldToken[]
  try {
    held = heldDeploymentTokens(process.env)
  } catch {
    // Settings that disagree with themselves: no token is ready.
    return { tokens: [], settingsValid: false }
  }
  // One point lookup per held contract: rows of contracts no longer listed
  // never hide the current ones.
  const states: TabContractState[] = []
  for (const token of held) {
    const row = await ctx.db
      .query('tabContractStates')
      .withIndex('by_contract', (q) =>
        q
          .eq('network', chain.network)
          .eq('tabContractId', token.balanceContract)
      )
      .first()
    if (row) states.push(row)
  }
  // No clock: a read's answer changes only when the stored state does. The
  // times come with each token, so a reader can see a state's age.
  return { tokens: readinessByToken(process.env, states), settingsValid: true }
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
