'use client'

/**
 * Where Write's tips block reads a passkey writer's state from: the
 * account's stage (`passkeys.myPasskey`), whether this deployment lets a
 * passkey writer turn tips on, and the turning-on request. One module, so
 * the passkey work's own hooks replace the stand-ins here and nowhere else
 * (and the browser fixture swaps this file).
 */
import { useCallback } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import {
  useTurnOnTips as useTurnOnTipsWith,
  type TurnOnTipsWiring,
} from '@/hooks/passkey/useTurnOnTips'
import type {
  PasskeyAvailability,
  PasskeyStage,
  TurnOnTipsState,
} from '@/lib/drafts/passkeyTips'

/** The signed-in writer's passkey account. `stage` is undefined while the
 * account has not answered. `retry` asks for the account's setup again;
 * false when it may not be tried now (a limit, a conflict). */
export function useMyPasskeyAccount(): {
  stage: PasskeyStage | undefined
  retry: () => Promise<boolean>
} {
  const mine = useQuery(api.passkeys.myPasskey)
  const retryMine = useMutation(api.passkeyAccountStore.retryMyAccount)
  const retry = useCallback(() => retryMine({}).catch(() => false), [retryMine])
  const stage: PasskeyStage | undefined =
    mine === undefined
      ? undefined
      : mine === null
        ? 'none'
        : mine.account === null
          ? 'wallet'
          : mine.account.stage
  return { stage, retry }
}

/**
 * Whether a writer's passkey can be made, and tips turned on with it. Tips
 * stay not turnable until the backend offers the article's sponsored
 * registration (its availability query and the two calls below): a passkey
 * writer reads that tips are not on for passkey accounts yet, and no button
 * leads nowhere.
 */
export function useWriterPasskeyAvailability():
  | PasskeyAvailability
  | undefined {
  return NOT_YET
}
const NOT_YET: PasskeyAvailability = { registration: false, turnOnTips: false }

/** The article as it is published, which the request hashes itself. */
export type TipsArticle = {
  id: string
  authorId: string
  title: string
  content: unknown
  contentVersion: number
}

/**
 * What the page needs to check and sign the registration itself (D77), all
 * null here today: the writer's deployed account with its passkey's id and
 * public key, the build's chain (with the passkey verifier's contract id),
 * the build's RPC URL, and the server's prepare and submit. Each is the
 * backend's or the build's to give; until every one is here the request
 * stays 'idle' and nothing loads.
 */
const NO_WIRING: TurnOnTipsWiring = {
  account: null,
  chain: null,
  rpcUrl: null,
  server: null,
  registered: false,
}

/**
 * Turning tips on with the writer's passkey (`hooks/passkey/useTurnOnTips`).
 * `run` is called from the tap itself and does nothing unless `state` is
 * 'ready'.
 */
export function useTurnOnTips(article: TipsArticle | null): {
  state: TurnOnTipsState
  run: () => void
  retry: () => void
  reload: () => void
} {
  return useTurnOnTipsWith(article, NO_WIRING)
}
