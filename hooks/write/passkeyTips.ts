'use client'

/**
 * Where Write's tips block reads a passkey writer's state from: the
 * account's stage (`passkeys.myPasskey`), whether this deployment lets a
 * passkey writer turn tips on (`sponsorStore.passkeyWriterAvailability`),
 * whether this page can sign for the account at all, and the turning-on
 * request. One module, so the browser fixture swaps this file.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useConvex, useMutation, useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useQueryState } from '@/lib/convex/useQueryState'
import type { TipsChain } from '@/lib/passkey/tipsChain'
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
 * Whether a writer's passkey can be made, and tips turned on with it, on
 * this deployment. Undefined while the query has not answered; a backend
 * that cannot answer (an error) is read as neither.
 */
export function useWriterPasskeyAvailability():
  | PasskeyAvailability
  | undefined {
  const answer = useQueryState(api.sponsorStore.passkeyWriterAvailability, {})
  if (answer.status === 'pending') return undefined
  return answer.status === 'success' ? answer.data : NOT_YET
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
 * The build's chain for the registration, read once. Its network and token
 * code load after the page (not in the desk's first load): undefined until
 * then, null when the build names no usable chain.
 */
let buildChain: TipsChain | null | undefined
let buildChainRead: Promise<TipsChain | null> | null = null
function useBuildChain(): TipsChain | null | undefined {
  const [chain, setChain] = useState(buildChain)
  useEffect(() => {
    if (buildChain !== undefined) {
      setChain(buildChain)
      return
    }
    let gone = false
    buildChainRead ??= import('@/lib/passkey/tipsChain').then(
      ({ buildTipsChain }) => (buildChain = buildTipsChain())
    )
    void buildChainRead.then((read) => {
      if (!gone) setChain(read)
    })
    return () => {
      gone = true
    }
  }, [])
  return chain
}

type Birth = {
  credentialId: string
  publicKey: string
  contractId: string
  birthConstructorArgsHash: string
}

/** The deployed account's record, when the account is ready. */
function useReadyBirth(): Birth | null | undefined {
  const mine = useQuery(api.passkeys.myPasskey)
  if (mine === undefined) return undefined
  const account = mine?.account
  if (!account || account.stage !== 'ready') return null
  const birth = account.birth
  // The record must name the account the backend reports as deployed.
  if (!birth || birth.contractId !== account.contractId) return null
  return birth
}

/**
 * Whether this page cannot sign for a passkey writer's account, so tips
 * cannot be turned on here (fails closed):
 * - the build names no chain or no WebAuthn verifier;
 * - a ready account's own constructor arguments do not hash, with the
 *   build's verifier, to the deploy record's `birthConstructorArgsHash`:
 *   the account trusts another verifier than this build names;
 * - a ready account has no complete deploy record.
 * Undefined while the build's chain, the account or the check has not
 * answered. False before the account is ready: there is nothing to sign for
 * yet.
 */
export function usePasskeyTipsClosed(): boolean | undefined {
  const mine = useQuery(api.passkeys.myPasskey)
  const birth = useReadyBirth()
  const build = useBuildChain()
  const verifier = build?.chain.verifierContractId ?? null
  const [checked, setChecked] = useState<{ key: string; ok: boolean } | null>(
    null
  )
  const key = birth && verifier ? birthKey(birth, verifier) : null
  const credentialId = birth?.credentialId
  const publicKey = birth?.publicKey
  const expected = birth?.birthConstructorArgsHash
  useEffect(() => {
    if (!key || !verifier || !credentialId || !publicKey || !expected) return
    let gone = false
    // The hash's XDR helpers stay out of the page's first load.
    void import('@/lib/passkey/approve').then(({ accountBirthHash }) => {
      if (gone) return
      const hash = accountBirthHash(credentialId, publicKey, verifier)
      setChecked({ key, ok: hash !== null && hash === expected })
    })
    return () => {
      gone = true
    }
  }, [key, verifier, credentialId, publicKey, expected])
  if (build === undefined) return undefined
  if (build === null) return true
  if (mine === undefined) return undefined
  if (mine?.account?.stage !== 'ready') return false
  if (!key) return true
  return checked?.key === key ? !checked.ok : undefined
}

function birthKey(birth: Birth, verifier: string): string {
  return [
    birth.contractId,
    birth.credentialId,
    birth.publicKey,
    birth.birthConstructorArgsHash,
    verifier,
  ].join('|')
}

/**
 * The writer's deployed passkey account and its passkey (id and raw public
 * key), from the deploy record; only once this page has checked that it can
 * sign for the account. One object while those values stay the same, so the
 * request is not made again on a render.
 */
function useWriterPasskey(): TurnOnTipsWiring['account'] {
  const birth = useReadyBirth()
  const closed = usePasskeyTipsClosed()
  const address = closed === false && birth ? birth.contractId : null
  const credentialId = birth?.credentialId ?? null
  const publicKey = birth?.publicKey ?? null
  return useMemo(
    () =>
      address && credentialId && publicKey
        ? { address, credentialId, publicKey }
        : null,
    [address, credentialId, publicKey]
  )
}

/**
 * The server's prepare and submit for an article's sponsored registration;
 * null where this deployment does not offer them. One object while the
 * answer stays the same.
 */
function useTurnOnTipsServer(): TurnOnTipsServer | null {
  const on = useWriterPasskeyAvailability()?.turnOnTips === true
  const convex = useConvex()
  return useMemo<TurnOnTipsServer | null>(
    () =>
      on
        ? {
            prepare: (input) =>
              convex.action(api.sponsor.prepareArticleRegistration, {
                ...input,
                articleId: input.articleId as Id<'articles'>,
              }),
            submit: async (input) => {
              await convex.action(api.sponsor.submitArticleRegistration, input)
            },
          }
        : null,
    [on, convex]
  )
}

/**
 * Turning tips on with the writer's passkey (`hooks/passkey/useTurnOnTips`).
 * The page checks and signs the registration itself: the writer's account
 * and passkey, the build's chain and RPC, the server's two calls, and the
 * network's confirmation (`chain.articles.getRegistration`). Until every
 * part is here the request stays 'idle' and nothing loads. `run` is called
 * from the tap itself and does nothing unless `state` is 'ready'. A new
 * request is asked for once when the block first shows, and after that only
 * on a press.
 */
export function useTurnOnTips(article: TipsArticle | null): {
  state: TurnOnTipsState
  run: () => void
  retry: () => void
} {
  const account = useWriterPasskey()
  const server = useTurnOnTipsServer()
  const build = useBuildChain()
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
      chain: build?.chain ?? null,
      rpcUrl: build?.rpcUrl ?? null,
      server,
      registered,
    }),
    [account, build, server, registered]
  )
  return useTurnOnTipsWith(article, wiring)
}
