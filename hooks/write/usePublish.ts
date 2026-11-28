'use client'

/**
 * Publishing a draft: the checks the account makes, said before the tap
 * (`lib/drafts/publishChecks`); on the tap, the writer's name and link
 * saved when they had none, the draft saved to the account, then
 * `write.publish` with the account revision the writer's words were saved
 * at, so what is published is exactly the text on their screen. No
 * permanent copy is made. After it, the article opens with the arrival
 * (`?live=1` and a one-minute token in this tab only).
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useConvex, useMutation, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { refusalCode } from './accountPort'
import { useRouter } from 'next/navigation'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { buildArticlePublicPath } from '@/lib/articles/public-url'
import { publishCheck, publishRefusalWords } from '@/lib/drafts/publishChecks'
import {
  JUST_PUBLISHED_KEY,
  JUST_PUBLISHED_LINE_KEY,
  type JustPublishedLine,
} from '@/lib/drafts/justPublished'
import { firstFullSentence } from '@/lib/drafts/shareLine'
import { tipsBeforePublishing } from '@/lib/drafts/tipsRegistrar'
import { publishWhenSaved } from '@/lib/drafts/publishWhenSaved'
import type { DraftSession } from '@/lib/drafts/session'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'

export type PublishProps = {
  session: DraftSession
  /** The chosen line went with an edit. */
  shareLineLost: boolean
}

function plainError(error: unknown): string {
  const words = publishRefusalWords(refusalCode(error))
  if (words) return words
  // The profile's own refusals (name, link) are already sentences.
  if (error instanceof ConvexError && typeof error.data === 'string')
    return `${error.data} Nothing was published.`
  return 'Publishing did not work. Nothing was published. Try again.'
}

/** How long Publish waits for the account's copy after a refusal whose
 * only cause may be the account's time. */
const HEAR_ROW_MS = 3_000

/**
 * The session's base once it has heard the account's copy at `updatedAt`
 * and found its own words there; null if it does not within
 * `HEAR_ROW_MS` (or the refusal gave no time).
 */
function baseReaches(
  session: DraftSession,
  updatedAt: number | undefined
): Promise<number | null> {
  if (updatedAt === undefined) return Promise.resolve(null)
  return new Promise((resolve) => {
    const check = () => {
      if (session.record.baseUpdatedAt !== updatedAt) return false
      done(updatedAt)
      return true
    }
    const done = (value: number | null) => {
      clearTimeout(timer)
      stop()
      resolve(value)
    }
    const timer = setTimeout(() => done(null), HEAR_ROW_MS)
    const stop = session.subscribe(() => void check())
    check()
  })
}

export function usePublish({ session, shareLineLost }: PublishProps) {
  const router = useRouter()
  const convex = useConvex()
  useSyncExternalStore(
    session.subscribe,
    () => session.version,
    () => session.version
  )
  const user = useQuery(api.users.getCurrentUser)
  const link = useQuery(api.walletLink.getMyWalletLink)
  const updateProfile = useMutation(api.users.updateProfile)
  const publishDraft = useMutation(api.write.publish)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // The sheet is open while this hook is mounted: a publish never happens
  // after the writer has left it.
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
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
  const check = publishCheck({
    title,
    doc,
    sources: deploymentSources(),
    user: { name: user?.name, username: user?.username },
    saved: session.status.kind === 'saved',
    held: session.held,
  })
  // What the Tips row says, from the account's state of the step and the
  // writer's receiving address (lib/drafts/tipsRegistrar.ts).
  const serverId = session.serverId
  const registration = useQuery(
    api.publishing.registrationState,
    serverId ? { articleId: serverId as Id<'articles'> } : 'skip'
  )
  const tipsWords = tipsBeforePublishing(
    serverId ? registration : undefined,
    link === undefined ? undefined : link?.state === 'verified'
  )
  const loading = user === undefined || link === undefined || !tipsWords
  const line = session.record.shareLine?.text ?? firstFullSentence(doc)

  /** Publishes; `profile` when the first-article form was shown. */
  const publish = useCallback(
    async (
      profile: {
        name: string
        saveHandle: () => Promise<{ username: string } | { error: string }>
      } | null
    ) => {
      if (busy) return
      setBusy(true)
      setFailure(null)
      try {
        let username = user?.username ?? ''
        let name = user?.name ?? ''
        if (profile) {
          await updateProfile({ name: profile.name.trim() })
          name = profile.name.trim()
          const saved = await profile.saveHandle()
          if ('error' in saved) {
            setFailure(saved.error)
            return
          }
          username = saved.username
        }
        // The account must hold exactly what the writer sees, within a
        // few seconds; and the writer must still be here.
        const outcome = await publishWhenSaved({
          session,
          stillOpen: () => open.current,
          online: () =>
            (
              convex as {
                connectionState?: () => { isWebSocketConnected: boolean }
              }
            ).connectionState?.().isWebSocketConnected ?? true,
          publish: async (id, base) => {
            const send = (at: number) =>
              publishDraft({
                id: id as Id<'articles'>,
                baseUpdatedAt: at,
                permanentCopy: false,
              })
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
              const moved = await baseReaches(session, refusal.updatedAt)
              if (moved === null) throw error
              return send(moved)
            }
          },
        })
        if (outcome.kind === 'left') return
        if (outcome.kind === 'offline') {
          setFailure(
            'You are offline, so nothing was published. Publish again when you are back online.'
          )
          return
        }
        if (outcome.kind === 'not-saved') {
          setFailure(
            'Your latest words are not saved to your account yet. Nothing was published. Try again when they are.'
          )
          return
        }
        const result = outcome.result
        const articleId = session.serverId!
        // The account holds the published article; the copy on this device
        // (with its share line, now on the card) has done its work.
        await session.forget()
        setPublished({
          articleId,
          line,
          handle: username,
          name,
          title,
          path: buildArticlePublicPath(username, result.slug),
        })
      } catch (error) {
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
        setBusy(false)
      }
    },
    [busy, convex, line, publishDraft, session, title, updateProfile, user]
  )

  /** Opens the article with the arrival (the token lasts a minute, so it
   * is written now, on the press). */
  const goToArticle = useCallback(() => {
    if (!published) return
    const { path, ...arrival } = published
    try {
      sessionStorage.setItem(
        JUST_PUBLISHED_KEY,
        JSON.stringify({ articleId: published.articleId, at: Date.now() })
      )
      sessionStorage.setItem(JUST_PUBLISHED_LINE_KEY, JSON.stringify(arrival))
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
    router.push(`${path}?live=1`)
  }, [published, router])

  return {
    loading,
    check,
    tipsWords,
    user,
    title,
    line,
    shareLineLost,
    busy,
    failure,
    alreadyLive,
    publish,
    published,
    goToArticle,
  }
}
