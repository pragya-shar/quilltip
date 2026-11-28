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
import { limitReason } from '@/lib/drafts/limits'
import { useRouter } from 'next/navigation'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { buildArticlePublicPath } from '@/lib/articles/public-url'
import { publishCheck } from '@/lib/drafts/publishChecks'
import {
  JUST_PUBLISHED_KEY,
  JUST_PUBLISHED_LINE_KEY,
  type JustPublishedLine,
} from '@/lib/drafts/justPublished'
import { firstFullSentence } from '@/lib/drafts/shareLine'
import { publishWhenSaved } from '@/lib/drafts/publishWhenSaved'
import type { DraftSession } from '@/lib/drafts/session'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'

export type PublishProps = {
  session: DraftSession
  /** The chosen line went with an edit. */
  shareLineLost: boolean
}

function plainError(error: unknown): string {
  switch (refusalCode(error)?.code) {
    case 'draft-changed':
      return 'Your latest words were still being saved. Nothing was published. Try again in a moment.'
    case 'already-published':
      return 'This article is already published.'
    case 'draft-not-found':
      return 'This draft is not in your account. Nothing was published.'
    case 'document-too-large':
      return `${limitReason('size')} Nothing was published.`
    case 'document-not-readable':
      return 'Part of this article cannot be shown to readers as it is. Open Read it to see what they would get. Nothing was published.'
  }
  const text =
    error instanceof ConvexError && typeof error.data === 'string'
      ? error.data
      : error instanceof Error
        ? error.message
        : ''
  if (/receiving wallet|receive tips|verified/i.test(text))
    return 'Publishing needs a receiving address for your tips that you have confirmed. Nothing was published.'
  if (/title/i.test(text))
    return 'Add a real title, then publish. Nothing was published.'
  if (/empty|content is required/i.test(text))
    return 'Write something first. Nothing was published.'
  if (/username/i.test(text))
    return 'Choose your link, then publish. Nothing was published.'
  return 'Publishing did not work. Nothing was published. Try again.'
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
    addressConfirmed: link?.state === 'verified',
    saved: session.status.kind === 'saved',
    held: session.held,
  })
  const loading = user === undefined || link === undefined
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
          publish: (id, base) =>
            publishDraft({
              id: id as Id<'articles'>,
              baseUpdatedAt: base,
              permanentCopy: false,
            }),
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
    router.push(`${path}?live=1`)
  }, [published, router])

  return {
    loading,
    check,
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
