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
 * Whether a writer's passkey can be made, and tips turned on with it. Until
 * the account offers this as a query (the sponsor's registration work),
 * neither: a passkey writer reads that tips are not on for passkey
 * accounts yet, and no button leads nowhere.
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
 * Turning tips on with the writer's passkey. `run` is called from the tap
 * itself and does nothing unless `state` is 'ready'. Until the passkey work
 * provides it, nothing is ever ready (availability above keeps the block
 * from offering it).
 */
export function useTurnOnTips(article: TipsArticle | null): {
  state: TurnOnTipsState
  run: () => void
  retry: () => void
  reload: () => void
} {
  void article
  return STAND_IN
}
const STAND_IN = {
  state: 'idle' as const,
  run: () => {},
  retry: () => {},
  reload: () => {},
}
