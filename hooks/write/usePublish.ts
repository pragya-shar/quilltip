'use client'

/**
 * Publishing a draft: the checks the account makes, said before the tap
 * (`lib/drafts/publishChecks`); on the tap, the writer's name and link
 * saved when they had none, the draft saved to the account, then
 * `write.publish` with the account revision the writer's words were saved
 * at, so what is published is exactly the text on their screen. A permanent
 * copy is requested only for an eligible draft by choice. The article
 * opens with the arrival (`?live=1` and a one-minute token in this tab only).
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useConvex, useMutation } from 'convex/react'
import { ConvexError } from 'convex/values'
import { refusalCode } from './accountPort'
import { useRouter } from 'next/navigation'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import type { Id } from '@/convex/_generated/dataModel'
import { buildArticlePublicPath } from '@/lib/articles/public-url'
import { OFFLINE_WORDS } from '@/lib/drafts/checkWords'
import { publishCheck, publishRefusalWords } from '@/lib/drafts/publishChecks'
import { permanentCopyOffer } from '@/lib/drafts/permanentCopy'
import {
  JUST_PUBLISHED_KEY,
  JUST_PUBLISHED_LINE_KEY,
  type JustPublishedLine,
} from '@/lib/drafts/justPublished'
import { canLinkLine, publishedSentence } from '@/lib/drafts/shareLine'
import { tipsRowWords } from '@/lib/drafts/tipsRow'
import {
  useMyPasskeyAccount,
  usePasskeyTipsClosed,
  useWriterPasskeyAvailability,
} from '@/hooks/write/passkeyTips'
import type { PasskeyPublishHooks } from '@/hooks/write/usePasskeyPublish'
import { useBoundAccount } from '@/hooks/auth/useBoundAccount'
import { useSessionQuery } from '@/hooks/write/useSessionQuery'
import { useOwnDraftCover } from '@/hooks/write/useDraft'
import { useWriterAuth } from '@/hooks/write/useWriterAuth'
import {
  PUBLISH_WAIT_MS,
  publishWhenSaved,
  retryBase,
  type PublishOutcome,
} from '@/lib/drafts/publishWhenSaved'
import type { DraftSession } from '@/lib/drafts/session'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'
import { shownExtras } from '@/lib/drafts/publishExtras'
import { sheetStack } from '@/shell/sheetStack'
import { noteLeaving } from '@/shell/address'

export type PublishProps = {
  session: DraftSession
  /** The chosen line went with an edit. */
  shareLineLost: boolean
  /** Signed out: Publish signs the writer up first, keeping the name and
   * link typed here for the publish that follows (EditorApp). */
  signIn?: (fields: { name: string; handle: string } | null) => void
  /** Signed out, where passkeys can be made: "Create a passkey and
   * publish" keeps the press around the passkey (EditorApp). */
  passkey?: PasskeyPublishHooks
  /** Back from signing up: the name and link typed before it. */
  kept?: { name: string; handle: string }
  /** Back from sign-in: the account this kept press belongs to. Sent to
   * server mutations so another account cannot publish or save profile
   * fields from it. */
  forAccount?: string
}

function plainError(error: unknown): string {
  const words = publishRefusalWords(refusalCode(error))
  if (words) return words
  // The profile's own refusals (name, link) are already sentences.
  if (error instanceof ConvexError && typeof error.data === 'string')
    return `${error.data} Nothing was published.`
  return 'Publishing did not work. Nothing was published. Try again.'
}

/** The account could not be reached to save a newcomer's name and link
 * (keepFirstProfile): nothing was saved or published. */
export const NOT_KEPT_WORDS =
  'Your name and link were not saved, and nothing was published. Press Publish to try again.'
export const WRONG_ACCOUNT_ON_DEVICE =
  'This browser is signed in to another account now. Nothing was published. Your draft is still on this device.'
export const WRONG_ACCOUNT_IN_ACCOUNT =
  'This browser is signed in to another account now. Nothing was published.'
const wrongAccountWords = (serverId: string | null) =>
  serverId === null ? WRONG_ACCOUNT_ON_DEVICE : WRONG_ACCOUNT_IN_ACCOUNT
/** A retry that ended because the writer left the sheet, went offline,
 * timed out waiting for sign-in confirmation, or switched accounts. */
const LEFT = Symbol('left')
const OFFLINE = Symbol('offline')
const NOT_SAVED = Symbol('not-saved')
const SWITCHED = Symbol('switched')
const NOT_SAVED_WORDS =
  'Your latest words are not saved to your account yet. Nothing was published. Try again when they are.'

export function usePublish(props: PublishProps) {
  const { session, shareLineLost } = props
  const router = useRouter()
  const convex = useConvex()
  const boundAccount = useBoundAccount()
  const auth = useWriterAuth()
  useSyncExternalStore(
    session.subscribe,
    () => session.version,
    () => session.version
  )
  // Nothing is sent while the check runs (`waits`), covered or not.
  const { waits, covered } = useOwnDraftCover(session, auth)
  const stored = session.status.kind !== 'not-saved' && !session.needsLeaveGuard
  const authState = useRef({
    loading: auth.loading,
    userId: auth.userId,
    waits,
  })
  authState.current = {
    loading: auth.loading,
    userId: auth.userId,
    waits,
  }
  const waiters = useRef(new Set<() => void>())
  useEffect(() => {
    for (const wake of [...waiters.current]) wake()
  }, [auth.loading, auth.userId, waits, session.version])
  useEffect(() => {
    const active = waiters.current
    return () => {
      for (const wake of [...active]) wake()
      active.clear()
    }
  }, [])
  // The account's own reads go out only with a session: signed out there
  // is nothing to read, so a signed-out writer's sheet never waits on them
  // or fails with them (useSessionQuery).
  const liveUser = useSessionQuery(api.users.getCurrentUser)
  const liveLink = useSessionQuery(api.walletLink.getMyWalletLink)
  const lastUser = useRef(liveUser)
  const lastLink = useRef(liveLink)
  if (liveUser !== undefined) lastUser.current = liveUser
  if (liveLink !== undefined) lastLink.current = liveLink
  const user = waits && liveUser === undefined ? lastUser.current : liveUser
  const link = waits && liveLink === undefined ? lastLink.current : liveLink
  const updateProfile = useMutation(api.users.updateProfile)
  const keepFirst = useMutation(api.handles.keepFirstProfile)
  const publishDraft = useMutation(api.write.publish)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [wrongAccount, setWrongAccount] = useState(false)
  // The sheet is open while this hook is mounted: a publish never happens
  // after the writer has left it.
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
  // On the sheet: mounted, and open in the stack (a closed sheet stays
  // mounted while it slides away).
  const onSheet = useCallback(
    () =>
      open.current &&
      sheetStack
        .get()
        .some((entry) => entry.id === 'write-publish' && entry.open),
    []
  )
  /** While sign-in is being re-checked (`waits`), hold any unsent publish
   * step without sending; resume only if the same writer is confirmed within
   * `deadline`. */
  const waitUntilConfirmed = useCallback(
    (
      targetAccount: string | undefined,
      deadline: number
    ): Promise<
      'ready' | 'left' | 'timeout' | 'wrong-account' | 'signed-out'
    > => {
      const checkNow = ():
        | 'ready'
        | 'left'
        | 'timeout'
        | 'wrong-account'
        | 'signed-out'
        | 'wait' => {
        if (!onSheet()) return 'left'
        if (authState.current.waits || authState.current.loading) {
          return Date.now() >= deadline ? 'timeout' : 'wait'
        }
        if (targetAccount !== undefined) {
          if (!authState.current.userId) return 'signed-out'
          if (authState.current.userId !== targetAccount) return 'wrong-account'
          // Wait for EditorApp's effect to restore session.account after
          // checking ends so saveNow() never sees syncs === false.
          if (session.record.ownerId === targetAccount && !session.syncs) {
            return Date.now() >= deadline ? 'timeout' : 'wait'
          }
        }
        return 'ready'
      }
      const initial = checkNow()
      if (initial !== 'wait') return Promise.resolve(initial)
      return new Promise((resolve) => {
        let done = false
        let stopStack: () => void = () => {}
        const finish = (
          outcome: 'ready' | 'left' | 'timeout' | 'wrong-account' | 'signed-out'
        ) => {
          if (done) return
          done = true
          window.clearTimeout(timer)
          stopStack()
          waiters.current.delete(wake)
          resolve(outcome)
        }
        const wake = () => {
          const next = checkNow()
          if (next !== 'wait') finish(next)
        }
        const timer = window.setTimeout(
          () => {
            const next = checkNow()
            finish(next === 'wait' ? 'timeout' : next)
          },
          Math.max(0, deadline - Date.now())
        )
        waiters.current.add(wake)
        stopStack = sheetStack.subscribe(wake)
      })
    },
    [onSheet, session]
  )
  /** The account says the article is already published: its address. */
  const [alreadyLive, setAlreadyLive] = useState<string | null>(null)
  /** The article, once published: the sheet then offers tips and the way
   * to the article. */
  const [published, setPublished] = useState<
    | (JustPublishedLine & {
        path: string
      })
    | null
  >(null)

  const doc = session.editorDoc
  const title = session.record.title
  // What the Tips row says, from the account's state of the step and the
  // writer's receiving address (lib/drafts/tipsRegistrar.ts).
  const serverId = session.serverId
  const registration = useSteadyQuery(
    api.publishing.registrationState,
    serverId ? { articleId: serverId as Id<'articles'> } : 'skip'
  )
  const signedOut = user === null
  // The share is said only where this person can turn tips on here
  // (lib/drafts/tipsRow.ts).
  const passkey = useMyPasskeyAccount()
  const availability = useWriterPasskeyAvailability()
  const passkeyClosed = usePasskeyTipsClosed()
  const tipsInput = {
    signedOut,
    passkey: passkey.stage,
    registration: serverId ? registration : undefined,
    addressConfirmed:
      link === undefined ? undefined : link?.state === 'verified',
    passkeyTurnOnTips: availability?.turnOnTips,
    passkeyClosed,
  }
  /** The Tips row, given whether the sheet leads with the passkey (known
   * to the sheet; it matters only signed out). */
  const tipsWords = (passkeyOffer: boolean | undefined) =>
    tipsRowWords({ ...tipsInput, passkeyOffer })
  // What an earlier editor set on the draft, which Write does not edit: a
  // cover image and tags, both kept unless the writer removes them here.
  const row = useSteadyQuery(
    api.articles.getArticleById,
    serverId ? { id: serverId as Id<'articles'> } : 'skip'
  )
  const storage = useQueryState(
    api.permanentStorage.isEnabled,
    user && serverId ? {} : 'skip',
    { callerIndependent: true }
  )
  const copyOffer = permanentCopyOffer(
    storage.status === 'success' ? storage.data : undefined,
    row,
    user?._id
  )
  const [copyFor, setCopyFor] = useState<string | null>(null)
  // What the sheet shows of them; the press sends it, and the account
  // publishes them only if the draft still holds exactly this.
  const shown = shownExtras(row ?? {})
  const [coverRemoved, setCoverRemoved] = useState(false)
  const cover = coverRemoved ? null : shown.cover
  const [tagsRemoved, setTagsRemoved] = useState(false)
  const tags = tagsRemoved ? [] : shown.tags
  const check = publishCheck({
    title,
    doc,
    sources: deploymentSources(),
    user: { name: user?.name, username: user?.username },
    // Signed out, signing up adds the draft to the account first.
    saved: signedOut || session.status.kind === 'saved',
    held: session.held,
    cover,
  })
  // Publish is offered once the draft's own record is here: nothing it
  // holds is published unseen.
  const loading =
    user === undefined ||
    (!signedOut &&
      (link === undefined ||
        !tipsWords(undefined) ||
        (!!serverId && row === undefined)))
  const passage = publishedSentence(doc, session.record.shareLine)
  const line = passage?.text ?? null

  /** Publishes; `profile` when the first-article form was shown, or
   * `saved` when the account already took the name and link
   * (`keepFirstProfile`). */
  const publish = useCallback(
    async (
      profile:
        | {
            name: string
            saveHandle: () => Promise<{ username: string } | { error: string }>
          }
        | { saved: { name: string; username: string } }
        | null,
      forAccount?: string
    ) => {
      // One publish per press, however fast the presses come: the ref
      // holds before React has drawn the busy state.
      if (running.current) return
      running.current = true
      setBusy(true)
      setFailure(null)
      setWrongAccount(false)
      try {
        let deadline = Date.now() + PUBLISH_WAIT_MS
        // Capture the intended account once on the press so both the first
        // publish attempt and any waited retry carry the first press's account.
        const targetAccount =
          forAccount ??
          props.forAccount ??
          boundAccount ??
          session.record.ownerId ??
          (user?._id ? String(user._id) : undefined)
        const gateBeforeProfile = await waitUntilConfirmed(
          targetAccount,
          deadline
        )
        if (gateBeforeProfile === 'left' || gateBeforeProfile === 'signed-out')
          return
        if (gateBeforeProfile === 'timeout') {
          setFailure(NOT_SAVED_WORDS)
          return
        }
        if (
          gateBeforeProfile === 'wrong-account' ||
          (targetAccount !== undefined &&
            user &&
            String(user._id) !== targetAccount)
        ) {
          setWrongAccount(true)
          setFailure(wrongAccountWords(session.serverId))
          return
        }
        let username = user?.username ?? ''
        let name = user?.name ?? ''
        if (profile && 'saved' in profile) {
          name = profile.saved.name
          username = profile.saved.username
        } else if (profile) {
          await updateProfile({ name: profile.name.trim() })
          name = profile.name.trim()
          const saved = await profile.saveHandle()
          if ('error' in saved) {
            setFailure(saved.error)
            return
          }
          username = saved.username
          // The name and link took their own time; the words get all of theirs.
          deadline = Date.now() + PUBLISH_WAIT_MS
        }
        const gateBeforeSave = await waitUntilConfirmed(targetAccount, deadline)
        if (gateBeforeSave === 'left' || gateBeforeSave === 'signed-out') return
        if (gateBeforeSave === 'timeout') {
          setFailure(NOT_SAVED_WORDS)
          return
        }
        if (gateBeforeSave === 'wrong-account') {
          setWrongAccount(true)
          setFailure(wrongAccountWords(session.serverId))
          return
        }
        const online = () =>
          (
            convex as {
              connectionState?: () => { isWebSocketConnected: boolean }
            }
          ).connectionState?.().isWebSocketConnected ?? true
        // The account must hold exactly what the writer sees, within a
        // few seconds; and the writer must still be here. If sign-in re-check
        // starts mid-save (pausing sync), wait within the same deadline and
        // try once more only if the same writer is confirmed in time.
        let outcome!: PublishOutcome<Awaited<ReturnType<typeof publishDraft>>>
        while (true) {
          outcome = await publishWhenSaved({
            session,
            stillOpen: onSheet,
            online,
            waitMs: Math.max(0, deadline - Date.now()),
            publish: async (id, base) => {
              const ensureConfirmed = async () => {
                const gate = await waitUntilConfirmed(targetAccount, deadline)
                if (gate === 'left' || gate === 'signed-out') throw LEFT
                if (gate === 'timeout') throw NOT_SAVED
                if (gate === 'wrong-account') throw SWITCHED
              }
              await ensureConfirmed()
              // The wait can be long: a call made with no connection would be
              // held and sent later, when the writer may be gone.
              if (!online()) throw OFFLINE
              const seenExtras = shown
              const send = (at: number) =>
                publishDraft({
                  id: id as Id<'articles'>,
                  baseUpdatedAt: at,
                  permanentCopy: id === copyOffer && id === copyFor,
                  shown: seenExtras,
                  ...(coverRemoved ? { removeCover: true } : {}),
                  ...(tagsRemoved ? { removeTags: true } : {}),
                  ...(targetAccount !== undefined
                    ? { forAccount: targetAccount }
                    : {}),
                })
              // The words the writer saw, as saved: a retry publishes these or
              // nothing.
              const seen = session.record.baseFingerprint
              try {
                return await send(base)
              } catch (error) {
                // The account's time moved since this device's last save. The
                // saving model hears the account's copy through its
                // subscription: if that copy holds exactly the words saved
                // here (a change that was not to the text: a mint, a tip), it
                // takes the account's time as its base, and Publish asks once
                // more at it. Otherwise the refusal stands: the draft changed
                // somewhere else, and the editor says so.
                const refusal = refusalCode(error)
                if (refusal?.code !== 'draft-changed') throw error
                const moved = await retryBase(session, refusal.updatedAt, seen)
                if (moved === null) throw error
                // The second ask is held to the first one's rules: the writer
                // is still on the sheet, confirmed, and online.
                await ensureConfirmed()
                if (!onSheet()) throw LEFT
                if (!online()) throw OFFLINE
                return send(moved)
              }
            },
          })
          if (
            outcome.kind === 'not-saved' &&
            (authState.current.waits || authState.current.loading) &&
            Date.now() < deadline
          ) {
            const resumed = await waitUntilConfirmed(targetAccount, deadline)
            if (resumed === 'ready') continue
            if (resumed === 'left' || resumed === 'signed-out') return
            if (resumed === 'wrong-account') {
              setWrongAccount(true)
              setFailure(wrongAccountWords(session.serverId))
              return
            }
          }
          break
        }
        if (outcome.kind === 'left') return
        if (outcome.kind === 'offline') {
          setFailure(OFFLINE_WORDS)
          return
        }
        if (outcome.kind === 'not-saved') {
          if (session.wrongAccount) {
            setWrongAccount(true)
            setFailure(wrongAccountWords(session.serverId))
          } else {
            setFailure(NOT_SAVED_WORDS)
          }
          return
        }
        const result = outcome.result
        const articleId = session.serverId!
        // The account holds the published article; the copy on this device
        // (with its share line, now on the card) has done its work.
        await session.forget()
        setPublished({
          articleId,
          contentVersion: result.contentVersion,
          line,
          passage: canLinkLine(line) ? passage : null,
          handle: username,
          name,
          title,
          path: buildArticlePublicPath(username, result.slug),
        })
      } catch (error) {
        if (error === LEFT) return
        if (error === OFFLINE) {
          setFailure(OFFLINE_WORDS)
          return
        }
        if (error === NOT_SAVED) {
          setFailure(NOT_SAVED_WORDS)
          return
        }
        if (
          error === SWITCHED ||
          refusalCode(error)?.code === 'WRONG_ACCOUNT'
        ) {
          setWrongAccount(true)
          setFailure(wrongAccountWords(session.serverId))
          return
        }
        if (refusalCode(error)?.code === 'already-published') {
          // Published already (from another tab or device): say so and
          // offer the way to it.
          const id = session.serverId
          const row = id
            ? ((await convex
                .query(api.articles.getArticleById, {
                  id: id as Id<'articles'>,
                })
                .catch(() => null)) as {
                slug?: string
                authorUsername?: string
              } | null)
            : null
          if (row?.slug && row.authorUsername)
            setAlreadyLive(buildArticlePublicPath(row.authorUsername, row.slug))
        }
        setFailure(plainError(error))
      } finally {
        running.current = false
        setBusy(false)
      }
    },
    [
      boundAccount,
      convex,
      copyFor,
      copyOffer,
      coverRemoved,
      line,
      passage,
      onSheet,
      props.forAccount,
      shown,
      tagsRemoved,
      publishDraft,
      session,
      title,
      updateProfile,
      user,
      waitUntilConfirmed,
    ]
  )

  /** Opens the article with the arrival (the token lasts a minute, so it
   * is written now, on the press). */
  const goToArticle = useCallback(() => {
    if (!published) return
    const { path, ...arrival } = published
    try {
      sessionStorage.removeItem(JUST_PUBLISHED_KEY)
      sessionStorage.removeItem(JUST_PUBLISHED_LINE_KEY)
      sessionStorage.setItem(JUST_PUBLISHED_LINE_KEY, JSON.stringify(arrival))
      sessionStorage.setItem(
        JUST_PUBLISHED_KEY,
        JSON.stringify({ articleId: published.articleId, at: Date.now() })
      )
    } catch {
      // Blocked storage: the article opens without the arrival.
    }
    // Back from the article comes to the article's own address (the
    // published article), never to the draft's device address.
    window.history.replaceState(
      window.history.state,
      '',
      `/write/${published.articleId}`
    )
    noteLeaving(path)
    router.push(`${path}?live=1`)
  }, [published, router])

  /** The name and link typed before signing up, saved by the account
   * only for an account made minutes ago with no chosen link (null: not
   * reached, nothing saved). */
  const keepFirstProfile = useCallback(
    (fields: { name: string; handle: string }, forAccount?: string) => {
      if (authState.current.waits || authState.current.loading)
        return Promise.resolve(null)
      const targetAccount =
        forAccount ??
        props.forAccount ??
        boundAccount ??
        (user?._id ? String(user._id) : undefined)
      return keepFirst({
        ...fields,
        ...(targetAccount !== undefined ? { forAccount: targetAccount } : {}),
      }).catch((error) => {
        if (refusalCode(error)?.code === 'WRONG_ACCOUNT') {
          setWrongAccount(true)
          setFailure(wrongAccountWords(session.serverId))
          return null
        }
        // Not reached: nothing was saved or published, and it is said.
        setFailure(NOT_KEPT_WORDS)
        return null
      })
    },
    [boundAccount, keepFirst, props.forAccount, session, user]
  )

  return {
    loading,
    // Also when the check ended on someone else: the sheet still holds the
    // writer's words while it slides away.
    covered: covered || session.foreign,
    stored,
    signedOut,
    keepFirstProfile,
    signIn: props.signIn ?? null,
    passkey: props.passkey ?? null,
    kept: props.kept ?? null,
    forAccount: props.forAccount,
    check,
    tipsWords,
    user,
    title,
    line,
    shareLineLost,
    busy,
    failure,
    wrongAccount,
    alreadyLive,
    publish,
    published,
    goToArticle,
    permanentCopy: {
      offered: serverId !== null && copyOffer === serverId,
      chosen: copyOffer !== null && copyFor === copyOffer,
      toggle: (checked: boolean) => setCopyFor(checked ? copyOffer : null),
      checking: storage.status === 'pending',
      status: row?.authorId === user?._id ? row?.arweaveStatus : undefined,
    },
    /** The draft's cover image, unless removed here. */
    cover,
    /** Takes the cover off this article when it is published. */
    removeCover: () => setCoverRemoved(true),
    /** The draft's tags, unless removed here. */
    tags,
    /** Takes the tags off this article when it is published. */
    removeTags: () => setTagsRemoved(true),
  }
}
