import { useEffect } from 'react'
import { paymentsStore } from '@/lib/payments/store'
import type { BalanceView } from '@/lib/pocket/types'

/** The renewal's code, only with the first tip on: the switch is a build
 * constant, so with it off this is `null` and the import is not built in. */
const loadRenewal =
  process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'
    ? () => import('@/shell/firstTipBar')
    : null

/**
 * Asks for a quiet renewal of this browser's testnet practice key while
 * Balance is read (`renewPracticeKeyQuietly`, shell/firstTipBar.ts), as the
 * app does when it opens signed in (shell/QuietRenewal.tsx). It asks for a
 * reader whose practice money started while grants are on, and only if the
 * session token still names that reader once the code has loaded.
 *
 * It asks each time Balance mounts and each time the reader becomes due
 * again (the balance read again, another reader). The renewal itself limits
 * what is sent: in each tab, one at a time for each reader, and none within
 * 10 minutes of that reader's last one. It renews only with a proof: when
 * this browser holds the reader's newest practice key, and that key ends
 * within a day or ended at most 7 days ago, it asks the server for a
 * one-time value, makes (or reuses) a device key, has the old key sign a
 * renewal message and sends it; the server registers the new key with one
 * Stellar testnet transaction. With no such key here, it asks for no key.
 * No prompt, no words, no money moved; a refusal changes nothing now.
 *
 * The call names no reader: the renewal reads the signed-in reader itself,
 * at once for its 10-minute limit (the reader checked just before) and again
 * along its way.
 */
export function usePracticeKeyRenewal(
  balance: BalanceView,
  /** Whose figures these are (`<userId>|<sessionId>`), or null. */
  owner: string | null
): void {
  const due =
    balance.status === 'ready' &&
    balance.practice?.started === true &&
    balance.practice.grantsOn
  useEffect(() => {
    if (!loadRenewal || !due || !owner) return
    void loadRenewal()
      .then((m) => {
        // The token may name another reader by now: then this asks nothing.
        if (paymentsStore.bound(owner)) m.renewPracticeKeyQuietly()
      })
      .catch(() => {
        // Nothing to say: the next press is the fallback.
      })
  }, [due, owner])
}
