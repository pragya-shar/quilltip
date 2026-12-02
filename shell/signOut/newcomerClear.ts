/**
 * What the newcomer package clears on sign-out, loaded only when a sign-out
 * runs (./newcomer). Only where the first-tip path is on (the build's
 * switch, or a fixture that turns it on): with it off, none of the newcomer
 * package loads.
 */
export async function clearNewcomer(): Promise<void> {
  const { firstTipState } = await import('@/shell/firstTipState')
  if (!firstTipState.enabled()) return
  const [store, flow, mark, services] = await Promise.all([
    import('@/shell/firstTip'),
    import('@/components/newcomer/pageFlow'),
    import('@/components/newcomer/giftMark'),
    import('@/components/newcomer/services'),
  ])
  // A first tip under way belongs to the account that signs out: its hold
  // ends, and nothing of it reaches the next person.
  store.firstTipWriter.set({ phase: 'idle' })
  // A reloaded page's "on its way" and its record were this reader's.
  store.endGiftWait()
  // The page's first-tip flow (a refusal, a passkey, an account) belongs to
  // that account too: the next person starts afresh.
  flow.resetPageFlow()
  // This browser's practice money key, and the mark that it held one, speak
  // only for the account that signs out.
  mark.giftMark.clear()
  // The quiet renewal's throttle needs nothing here: it is keyed by the
  // session pair, which a new sign-in always changes.
  // A build with the first tip off has no live services, so no key of
  // theirs to forget: the rest of the sign-out goes on.
  const live = await services.newcomerServices().catch(() => null)
  await live?.forgetGiftKey()
}
