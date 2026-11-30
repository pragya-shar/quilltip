import type { SignOutCleanup, SignOutWarning } from './types'

/**
 * Runs `clear` only where the first-tip path is on (the build's switch, or
 * a fixture that turns it on): with it off, sign-out loads none of the
 * newcomer package.
 */
const whenOn =
  (clear: () => Promise<unknown>): SignOutCleanup['run'] =>
  async () => {
    const { firstTipState } = await import('@/shell/firstTipState')
    if (!firstTipState.enabled()) return
    await clear()
  }

/** What the newcomer package clears on sign-out. Owned by that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    // A first tip under way belongs to the account that signs out: its
    // figures' hold ends, and nothing of it reaches the next person.
    name: 'first tip',
    run: whenOn(() =>
      import('@/shell/firstTip').then((m) =>
        m.firstTipWriter.set({ phase: 'idle' })
      )
    ),
  },
  {
    // The page's first-tip flow (a refusal, a passkey, an account) belongs
    // to the account that signs out: the next person starts afresh.
    name: 'first tip flow',
    run: whenOn(() =>
      import('@/components/newcomer/pageFlow').then((m) => m.resetPageFlow())
    ),
  },
  {
    // This browser's practice money key, and the mark that it held one,
    // speak only for the account that signs out.
    name: 'practice key',
    run: whenOn(() =>
      Promise.all([
        import('@/components/newcomer/giftMark'),
        import('@/components/newcomer/services'),
      ]).then(([mark, services]) => {
        mark.giftMark.clear()
        return services.newcomerServices().then((live) => live.forgetGiftKey())
      })
    ),
  },
]

/** What the newcomer package warns of before sign-out. */
export const warnings: readonly SignOutWarning[] = []
