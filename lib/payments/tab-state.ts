/**
 * Whether the server accepts tab tips, opening and top-ups at `now`, by the
 * client's own clock: settlement is on, the deployment is ready by every
 * stored value (`tabReady`), and the Tab's state was last read whole at most
 * `tabStateMaxSilenceMs` ago. The server applies the same rule
 * (`tabReadyForOperation` in convex/lib/chain/tabReadiness.ts), so a screen
 * says tips are paused before a reader presses, not after a refusal.
 *
 * A field the server does not send counts as allowing: an older server, or a
 * fixture, keeps today's meaning, where only `enabled` counts.
 *
 * Pure: no clock, no imports. Callers pass the time.
 */
export type TabStateTerms = {
  enabled: boolean
  tabReady?: boolean
  tabStateReadAt?: number | null
  tabStateMaxSilenceMs?: number
}

export function acceptsTabTipsAt(terms: TabStateTerms, now: number): boolean {
  if (!terms.enabled || terms.tabReady === false) return false
  const { tabStateReadAt: readAt, tabStateMaxSilenceMs: limit } = terms
  if (typeof limit !== 'number') return true
  if (typeof readAt !== 'number') return terms.tabReady === undefined
  return now - readAt <= limit
}

/**
 * The time after which `acceptsTabTipsAt` turns false by the clock alone
 * (1 ms past the limit), or Infinity when the clock cannot change the
 * answer. A page left open checks again then.
 */
export function tabTipsStopAt(terms: TabStateTerms, now: number): number {
  const { tabStateReadAt: readAt, tabStateMaxSilenceMs: limit } = terms
  if (typeof readAt !== 'number' || typeof limit !== 'number') return Infinity
  const at = readAt + limit + 1
  return at > now ? at : Infinity
}
