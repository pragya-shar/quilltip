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
 * what is sent: in each tab, one at a time for a reader, and none within 10
 * minutes of the last one for the same reader, unless one for another reader
 * ran in between. When this browser holds the reader's practice key and it
 * has ended or ends within a day, the renewal makes (or reuses) a device
 * key, has the old key sign a renewal message and sends it to the server,
 * which registers the new key with one Stellar testnet transaction.
 * Otherwise it sends at most two queries, or nothing. No prompt, no words,
 * no money moved; a refusal changes nothing now.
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
