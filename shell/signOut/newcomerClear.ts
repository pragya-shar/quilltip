/**
 * What the newcomer package clears on sign-out, loaded only when a sign-out
 * runs (./newcomer). Only where the first-tip path is on (the build's
 * switch, or a fixture that turns it on): with it off, none of the newcomer
 * package loads.
 */
/** The quiet renewal's stored starts (shell/firstTipBar.ts). */
const RENEWAL_START_PREFIX = 'qt:practice-renewal-start:'

function clearRenewalStarts() {
  try {
    const storage = window.localStorage
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key?.startsWith(RENEWAL_START_PREFIX)) keys.push(key)
    }
    for (const key of keys) storage.removeItem(key)
  } catch {
    // No storage here: nothing was kept.
  }
}

export async function clearNewcomer(retired = false): Promise<void> {
  const { firstTipState } = await import('@/shell/firstTipState')
  if (!firstTipState.enabled()) return
  const [store, flow, mark, services, here] = await Promise.all([
    import('@/shell/firstTip'),
    import('@/components/newcomer/pageFlow'),
    import('@/components/newcomer/giftMark'),
    import('@/components/newcomer/services'),
    import('@/components/newcomer/practiceHere'),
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
  if (!retired) mark.giftMark.clear()
  // Key requests still out, and their answers, were that account's.
  here.resetKeyAsks()
  // The quiet renewal's stored starts name that user and a time: they go.
  // (Its in-tab throttle is keyed by the session pair, which a new
  // sign-in always changes.)
  clearRenewalStarts()
  // A build with the first tip off has no live services, so no key of
  // theirs to forget: the rest of the sign-out goes on.
  if (retired) return
  const live = await services.newcomerServices().catch(() => null)
  await live?.forgetGiftKey()
}
