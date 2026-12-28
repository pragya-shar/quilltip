'use client'

/**
 * Where Write's tips block reads a passkey writer's state from: the
 * account's stage (`passkeys.myPasskey`), whether this deployment lets a
 * passkey writer turn tips on (`sponsorStore.passkeyWriterAvailability`),
 * whether this page can sign for the account at all, and the turning-on
 * request. One module, so the browser fixture swaps this file.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { useConvex, useMutation } from 'convex/react'
import { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useQueryState } from '@/lib/convex/useQueryState'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { useSessionQuery } from '@/hooks/write/useSessionQuery'
import type { TipsChain } from '@/lib/passkey/tipsChain'
import type { TurnOnTipsServer } from '@/lib/passkey/turnOnTips'
import {
  checkTipsArticle,
  type TipsArticleCheck,
  type TipsArticleRow,
} from '@/lib/passkey/tipsArticle'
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
  // Only with a session: signed out there is no passkey (useSessionQuery).
  const mine = useSessionQuery(api.passkeys.myPasskey)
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
  const answer = useQueryState(
    api.sponsorStore.passkeyWriterAvailability,
    {},
    { callerIndependent: true }
  )
  if (answer.status === 'pending') return undefined
  return answer.status === 'success' ? answer.data : NOT_YET
}
const NOT_YET: PasskeyAvailability = { registration: false, turnOnTips: false }

/** The article as it is published, which the request hashes itself. */
export type { TipsArticle } from '@/lib/passkey/turnOnTips'

/**
 * Code this module loads after the page (the build's chain, the verifier
 * check) that did not load: the tips block says tips are not available
 * right now, and its Try again loads it again. Nothing is signed meanwhile.
 */
let loadFailed = false
let loadAttempt = 0
const loadListeners = new Set<() => void>()
const subscribeLoad = (listener: () => void) => {
  loadListeners.add(listener)
  return () => {
    loadListeners.delete(listener)
  }
}
function failLoad() {
  if (loadFailed) return
  loadFailed = true
  for (const listener of loadListeners) listener()
}
/** Loads again what did not load. */
export function reloadPasskeyTips() {
  if (!loadFailed) return
  loadFailed = false
  loadAttempt++
  buildChainRead = null
  for (const listener of loadListeners) listener()
}
const useLoadFailed = () =>
  useSyncExternalStore(
    subscribeLoad,
    () => loadFailed,
    () => false
  )
const useLoadAttempt = () =>
  useSyncExternalStore(
    subscribeLoad,
    () => loadAttempt,
    () => 0
  )

/**
 * The build's chain for the registration, read once. Its network and token
 * code load after the page (not in the desk's first load): undefined until
 * then, null when the build names no usable chain.
 */
let buildChain: TipsChain | null | undefined
let buildChainRead: Promise<TipsChain | null> | null = null
function useBuildChain(): TipsChain | null | undefined {
  const [chain, setChain] = useState(buildChain)
  const attempt = useLoadAttempt()
  useEffect(() => {
    if (buildChain !== undefined) {
      setChain(buildChain)
      return
    }
    let gone = false
    buildChainRead ??= import('@/lib/passkey/tipsChain').then(
      ({ buildTipsChain }) => (buildChain = buildTipsChain())
    )
    buildChainRead.then(
      (read) => {
        if (!gone) setChain(read)
      },
      () => {
        buildChainRead = null
        failLoad()
      }
    )
    return () => {
      gone = true
    }
  }, [attempt])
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
  // Only with a session: signed out there is no passkey (useSessionQuery).
  const mine = useSessionQuery(api.passkeys.myPasskey)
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
  // Only with a session: signed out there is no passkey (useSessionQuery).
  const mine = useSessionQuery(api.passkeys.myPasskey)
  const birth = useReadyBirth()
  const build = useBuildChain()
  const attempt = useLoadAttempt()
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
    import('@/lib/passkey/approve').then(
      ({ accountBirthHash }) => {
        if (gone) return
        const hash = accountBirthHash(credentialId, publicKey, verifier)
        setChecked({ key, ok: hash !== null && hash === expected })
      },
      () => {
        if (!gone) failLoad()
      }
    )
    return () => {
      gone = true
    }
  }, [key, verifier, credentialId, publicKey, expected, attempt])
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
 * sign for the account (`closed` is false). One object while those values
 * stay the same, so a render builds nothing new.
 */
function useWriterPasskey(
  closed: boolean | undefined
): TurnOnTipsWiring['account'] {
  const mine = useSessionQuery(api.passkeys.myPasskey)
  const birth = useReadyBirth()
  const address = closed === false && birth ? birth.contractId : null
  const active = mine?.signer ?? birth
  const credentialId = active?.credentialId ?? null
  const publicKey = active?.publicKey ?? null
  const ruleId =
    mine?.signer && 'ruleId' in mine.signer ? mine.signer.ruleId : undefined
  return useMemo(
    () =>
      address && credentialId && publicKey
        ? {
            address,
            credentialId,
            publicKey,
            ...(ruleId !== undefined ? { ruleId } : {}),
          }
        : null,
    [address, credentialId, publicKey, ruleId]
  )
}

/**
 * The server's prepare and submit for an article's sponsored registration;
 * null where this deployment does not offer them. One object while the
 * answer stays the same.
 */
/**
 * Whether the backend's socket is up, read from the client itself.
 * `convex/react`'s own `useConvexConnectionState` is not used: importing it
 * keeps it in the shared Convex chunk every route loads
 * (`FORBIDDEN_FIRST_LOAD_TEXT`). Server rendering counts as connected; the
 * block says nothing of a connection before its bound anyway.
 */
function useSocketConnected(): boolean {
  const convex = useConvex()
  const subscribe = useCallback(
    (changed: () => void) => convex.subscribeToConnectionState(() => changed()),
    [convex]
  )
  return useSyncExternalStore(
    subscribe,
    () => convex.connectionState().isWebSocketConnected,
    () => true
  )
}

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
 * Turning tips on with the writer's passkey (`hooks/passkey/useTurnOnTips`)
 * for one article. The page checks and signs the registration itself: the
 * article as the account answers it, checked against this block's article,
 * the signed-in writer and the title the approval names
 * (`lib/passkey/tipsArticle.ts`); the writer's account and passkey, checked
 * against the build's verifier (`closed`); the build's chain and RPC; the
 * server's two calls; and the network's confirmation
 * (`chain.articles.getRegistration`). A mount reads these and asks for
 * nothing: the first request is made on the writer's press (`retry`), and
 * `run` opens the passkey sheet for a request held. Until every part is here
 * the state is 'loading' and nothing loads; a part that did not load is
 * 'unavailable', and `retry` loads it again (so does the browser coming back
 * online). `connected`: the backend's connection is up and the browser is
 * online; the block says when it is not.
 */
export function useTurnOnTips(input: {
  articleId: string
  /** The title the approval names. */
  title: string
  /** This deployment lets a passkey writer turn tips on, and the account is
   * ready: only then is the article read. */
  enabled: boolean
}): {
  state: TurnOnTipsState
  /** This page cannot sign for the account (`usePasskeyTipsClosed`). */
  closed: boolean | undefined
  /** The account's answer for the article, as checked. */
  article: TipsArticleCheck['kind']
  connected: boolean
  run: () => void
  cancel: () => void
  retry: () => void
} {
  const { articleId, title, enabled } = input
  const closed = usePasskeyTipsClosed()
  const failed = useLoadFailed()
  // What did not load loads again, by itself, when the browser is back
  // online.
  useEffect(() => {
    if (!failed) return
    const back = () => reloadPasskeyTips()
    window.addEventListener('online', back)
    return () => window.removeEventListener('online', back)
  }, [failed])
  const socket = useSocketConnected()
  const connected =
    socket && !(typeof navigator !== 'undefined' && navigator.onLine === false)
  const user = useSteadyQuery(api.users.getCurrentUser, enabled ? {} : 'skip')
  const row = useSteadyQuery(
    api.articles.getArticleById,
    enabled && closed === false ? { id: articleId as Id<'articles'> } : 'skip'
  ) as TipsArticleRow | null | undefined
  const userId =
    user === undefined ? undefined : user ? (user._id as string) : null
  // One object while the answer stays the same: no new check on a render.
  const check = useMemo(
    () => checkTipsArticle(row, { articleId, userId, title }),
    [row, articleId, userId, title]
  )
  const article = check.kind === 'ok' ? check.article : null
  const account = useWriterPasskey(closed)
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
  const tips = useTurnOnTipsWith(article, wiring)
  const tipsRetry = tips.retry
  const retry = useCallback(() => {
    if (loadFailed) reloadPasskeyTips()
    else tipsRetry()
  }, [tipsRetry])
  const state: TurnOnTipsState =
    tips.state === 'on'
      ? 'on'
      : failed
        ? 'unavailable'
        : tips.wired
          ? tips.state
          : 'loading'
  return {
    state,
    closed,
    article: check.kind,
    connected,
    run: tips.run,
    cancel: tips.cancel,
    retry,
  }
}
