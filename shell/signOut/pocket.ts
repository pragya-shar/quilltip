import type { SignOutAction, SignOutCleanup, SignOutWarning } from './types'

/** What the pocket package clears on sign-out. Owned by that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    // The last reader's balance, earnings and activity in the payments
    // store, so the next person never reads them.
    name: 'payments figures',
    run: () =>
      import('@/lib/payments/store').then((m) =>
        m.paymentsStore.setAuth('signed-out')
      ),
  },
  {
    // Tips this browser kept for the last reader: one that never left it
    // goes; a signed one stays (at most a day) so its outcome can still be
    // answered by the server when its reader returns, without the article
    // title, the writer's name or the line's text.
    name: 'unsent tips',
    run: () =>
      Promise.all([
        import('@/lib/payments/outbox'),
        import('@/lib/payments/tipEnds'),
      ]).then(([outbox, ends]) => {
        outbox.createOutbox().leaveAtSignOut()
        ends.forgetTipIds()
      }),
  },
  {
    // This tab's warning that a wallet tip of the last reader was never
    // confirmed. A wallet tip that can still arrive stays, to be checked,
    // without whose it was: nobody is told how it ends, also not the same
    // reader once they are back.
    name: 'wallet tip warning',
    run: () => import('@/lib/walletTip/pending').then((m) => m.forgetReader()),
  },
  {
    // Whether the last person writes.
    name: 'balance writer state',
    run: () =>
      import('@/components/pocket/writerMemory').then((m) =>
        m.writerMemory.forget()
      ),
  },
  {
    // Signing out ends quick tips on this device: its keys go, so the next
    // sign-in here asks the wallet once before quick tips. A stop that did
    // not finish before the sign-out (`unfinished`) stays noted "not
    // confirmed" for that reader (noted before asking, cleared only on the
    // server's answer) and is tried again at the next sign-in.
    name: 'quick tips keys',
    run: ({ retired }) =>
      retired
        ? undefined
        : import('@/lib/addMoney/signOut').then((m) => m.forgetOnSignOut()),
  },
]

/**
 * What the pocket package does before the session ends, while the token is
 * still held: Quilltip stops accepting tips under this browser's quick-tips
 * keys (no wallet step), so a key that somehow survived the cleanup above
 * could not tip. The shell bounds it and never waits beyond that.
 */
export const beforeSignOut: readonly SignOutAction[] = [
  {
    name: 'stop quick tips keys',
    run: ({ userId }) =>
      import('@/lib/addMoney/signOut').then((m) => m.stopBeforeSignOut(userId)),
  },
]

/** What the pocket package warns of before sign-out. Owned by that package. */
export const warnings: readonly SignOutWarning[] = []
