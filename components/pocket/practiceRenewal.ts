import { useEffect } from 'react'
import { paymentsActions } from '@/lib/payments/storeActions'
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
 * what is sent: one at a time for each reader across this browser's tabs,
 * and none within `RENEW_EVERY_MS` of that reader's last one. It renews only
 * with a proof: when this browser holds the reader's newest practice key and
 * that key ends within `RENEW_AHEAD_MS` or ended at most a key's life ago,
 * it asks the server for a one-time value, makes (or reuses) a device key,
 * has the old key sign a renewal message and sends it as a renewal only;
 * the server registers the new key with one Stellar testnet transaction.
 * With no such key here, it asks for no key. No prompt, no words, no money
 * moved; a refusal changes nothing now.
 *
 * The server renews silently only while the reader's passkey was used within
 * `RENEWAL_PASSKEY_DAYS` (convex/lib/practiceKeyDays.ts). Past that, it
 * refuses this renewal, and Balance still shows nothing about it: the
 * reader's next tip press on an article asks for the key itself
 * (components/read/practicePress.ts), the server refuses that too, and the
 * first-tip sheet opens on "Confirm it's you": one passkey sign-in, the
 * key, and the next press tips.
 *
 * The call names the reader whose figures these are (`owner`): the renewal
 * asks nothing when the token names another by then, and every later step
 * is for that reader.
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
        if (paymentsActions.bound(owner))
          m.renewPracticeKeyQuietly(Date.now(), owner)
      })
      .catch(() => {
        // Nothing to say: the next press is the fallback.
      })
  }, [due, owner])
}
