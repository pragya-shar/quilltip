/**
 * The scheduled check of the Tab state's age (`watchTabState`). Tab tips,
 * opening a tab and top-ups stop when the Tab's state was last read whole
 * more than `TAB_STATE_MAX_SILENCE_MS` ago. A refusal logs that only when a
 * reader tries something; this check logs it every quarter of an hour while
 * it holds, and warns earlier, while refreshes fail and tips still go
 * through. What to do is in docs/operations/chain-runbook.md, "Tab tips not
 * ready".
 */
import { internalMutation } from '../_generated/server'
import { cachedChainConfig, watchTabState } from '../lib/chain/tabReadiness'

/** How often the check runs, in minutes. */
export const TAB_STATE_WATCH_MINUTES = 15

/**
 * A mutation, not a query, because a cron runs only mutations and actions.
 * It writes nothing.
 */
export const check = internalMutation({
  args: {},
  handler: async (ctx) =>
    watchTabState(process.env, await cachedChainConfig(ctx), Date.now()),
})
