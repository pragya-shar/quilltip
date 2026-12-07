'use client'

/**
 * Where Write's tips block reads a passkey writer's state from: the
 * account's stage (`passkeys.myPasskey`), whether this deployment lets a
 * passkey writer turn tips on, and the turning-on request. One module, so
 * the passkey work's own hooks replace the stand-ins here and nowhere else
 * (and the browser fixture swaps this file).
 */
import { useCallback, useMemo } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useQueryState } from '@/lib/convex/useQueryState'
import { buildTipsChain } from '@/lib/passkey/tipsChain'
import type { TurnOnTipsServer } from '@/lib/passkey/turnOnTips'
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

/** The build's chain for the registration; read once. */
const BUILD_CHAIN = buildTipsChain()

/**
 * The writer's deployed passkey account and its passkey (id and raw public
 * key), as the backend reports them for the signed-in writer. Null until the
 * backend gives them (the sponsored registration work).
 */
function useWriterPasskey(): TurnOnTipsWiring['account'] {
  return null
}

/**
 * The server's prepare and submit for an article's sponsored registration.
 * Null until the backend offers them.
 */
function useTurnOnTipsServer(): TurnOnTipsServer | null {
  return null
}

/**
 * Turning tips on with the writer's passkey (`hooks/passkey/useTurnOnTips`).
 * The page checks and signs the registration itself: the writer's account
 * and passkey, the build's chain and RPC, the server's two calls, and the
 * network's confirmation (`chain.articles.getRegistration`). Until every
 * part is here the request stays 'idle' and nothing loads. `run` is called
 * from the tap itself and does nothing unless `state` is 'ready'.
 */
export function useTurnOnTips(article: TipsArticle | null): {
  state: TurnOnTipsState
  run: () => void
  retry: () => void
} {
  const account = useWriterPasskey()
  const server = useTurnOnTipsServer()
  // "On" is the indexer's confirmation from Core's event. Read without
  // throwing: a deployment without the chain's settings answers an error.
  const registration = useQueryState(
    api.chain.articles.getRegistration,
    article ? { articleId: article.id as Id<'articles'> } : 'skip'
  )
  const registered =
    registration.status === 'success' &&
    registration.data?.registration?.status === 'REGISTERED'
  const wiring = useMemo<TurnOnTipsWiring>(
    () => ({
      account,
      chain: BUILD_CHAIN?.chain ?? null,
      rpcUrl: BUILD_CHAIN?.rpcUrl ?? null,
      server,
      registered,
    }),
    [account, server, registered]
  )
  return useTurnOnTipsWith(article, wiring)
}
