'use client'

/**
 * The desk's data and actions: the account's drafts and published articles,
 * this device's drafts (read after first paint), adding signed-out drafts
 * to the account on the writer's tap, and delete with a short Undo. Until
 * the account offers a bounded desk list, the drafts come from
 * `articles.getUserDrafts` (every draft with its body; fine at testnet
 * size) and published articles from `getCreatorRecentWork`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useConvex, useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { DraftRecord } from '@/lib/drafts/record'
import {
  deskDrafts,
  type AccountDraft,
  type DeskDraft,
} from '@/lib/drafts/desk'
import { makeAccountPort, makeRowReader } from './accountPort'

/** How long a deleted draft can be brought back before it goes. */
export const UNDO_MS = 5_000

export type PublishedRow = {
  id: string
  title: string
  href: string | null
  at: number
}

type Auth = { loading: boolean; userId: string | null }

export function useDrafts(auth: Auth) {
  const convex = useConvex()
  const signedIn = !auth.loading && auth.userId !== null
  const account = useQuery(
    api.articles.getUserDrafts,
    signedIn ? {} : 'skip'
  ) as AccountDraft[] | undefined
  const recent = useQuery(
    api.articles.getCreatorRecentWork,
    signedIn ? { limit: 20 } : 'skip'
  )
  const [records, setRecords] = useState<DraftRecord[] | null>(null)
  const [deleting, setDeleting] = useState<Map<string, DeskDraft>>(new Map())
  const [failed, setFailed] = useState<string | null>(null)
  const timers = useRef(
    new Map<
      string,
      { timer: ReturnType<typeof setTimeout>; draft: DeskDraft }
    >()
  )

  const reload = useCallback(async () => {
    const { writeStore } = await import('@/lib/drafts/openStore')
    const store = await writeStore(auth.userId)
    setRecords(await store.list())
  }, [auth.userId])

  // This device's drafts, after first paint; then, signed in, tidy the
  // store and send any words a closed tab left only here.
  useEffect(() => {
    if (auth.loading) return
    let cancelled = false
    void (async () => {
      const [{ writeStore }, maintenance, { sendWaitingDrafts }, storage] =
        await Promise.all([
          import('@/lib/drafts/openStore'),
          import('@/lib/drafts/maintenance'),
          import('@/lib/drafts/session'),
          import('@/lib/drafts/deviceStore'),
        ])
      const store = await writeStore(auth.userId)
      if (cancelled) return
      setRecords(await store.list())
      if (!auth.userId) return
      const open = await maintenance.openDraftIds()
      const sent = await sendWaitingDrafts({
        store,
        userId: auth.userId,
        account: makeAccountPort(convex, auth.userId),
        readRow: makeRowReader(convex, auth.userId),
        open,
        storage: storage.safeLocalStorage(),
      })
      await maintenance.pruneRecords(store, auth.userId, open)
      if (!cancelled && sent >= 0) setRecords(await store.list())
    })()
    return () => {
      cancelled = true
    }
  }, [auth.loading, auth.userId, convex])

  const drafts = useMemo(() => {
    const rows = deskDrafts(signedIn ? account : [], records ?? [], auth.userId)
    return rows.filter((row) => !deleting.has(row.key))
  }, [account, records, auth.userId, signedIn, deleting])

  const published: PublishedRow[] = useMemo(
    () =>
      (recent ?? [])
        .filter((a) => a.published)
        .map((a) => ({
          id: a._id,
          title: a.title,
          href:
            a.authorUsername && a.slug
              ? `/${a.authorUsername}/${a.slug}`
              : null,
          at: a.updatedAt,
        })),
    [recent]
  )

  /** Drafts written signed out on this browser, while signed in. */
  const ownerless = useMemo(
    () => (signedIn ? drafts.filter((d) => d.ownerless) : []),
    [drafts, signedIn]
  )

  const addToAccount = useCallback(async () => {
    if (!auth.userId) return
    const [{ writeStore }, { DraftSession }, { safeLocalStorage }] =
      await Promise.all([
        import('@/lib/drafts/openStore'),
        import('@/lib/drafts/session'),
        import('@/lib/drafts/deviceStore'),
      ])
    const store = await writeStore(auth.userId)
    const port = makeAccountPort(convex, auth.userId)
    for (const draft of ownerless) {
      if (!draft.localId) continue
      const session = await DraftSession.open(
        {
          store,
          userId: auth.userId,
          account: port,
          storage: safeLocalStorage(),
        },
        { kind: 'local', localId: draft.localId }
      )
      await session.addToAccount()
      await session.settled()
      await session.close()
    }
    await reload()
  }, [auth.userId, convex, ownerless, reload])

  const finishDelete = useCallback(
    async (draft: DeskDraft) => {
      timers.current.delete(draft.key)
      const { writeStore } = await import('@/lib/drafts/openStore')
      const store = await writeStore(auth.userId)
      try {
        if (draft.serverId)
          await convex.mutation(api.articles.deleteArticle, {
            id: draft.serverId as Id<'articles'>,
          })
        // The words leave this device only once the account has deleted.
        for (const record of await store.list())
          if (
            record.localId === draft.localId ||
            (draft.serverId && record.serverId === draft.serverId)
          )
            await store.remove(record.localId)
        setFailed(null)
      } catch {
        setFailed(draft.title || 'Untitled')
      } finally {
        setDeleting((now) => {
          const next = new Map(now)
          next.delete(draft.key)
          return next
        })
        await reload()
      }
    },
    [auth.userId, convex, reload]
  )

  const remove = useCallback(
    (draft: DeskDraft) => {
      setDeleting((now) => new Map(now).set(draft.key, draft))
      timers.current.set(draft.key, {
        timer: setTimeout(() => void finishDelete(draft), UNDO_MS),
        draft,
      })
    },
    [finishDelete]
  )

  const undo = useCallback((key: string) => {
    const pending = timers.current.get(key)
    if (pending) clearTimeout(pending.timer)
    timers.current.delete(key)
    setDeleting((now) => {
      const next = new Map(now)
      next.delete(key)
      return next
    })
  }, [])

  // Leaving the desk during the Undo window deletes as promised (closing
  // the page instead leaves the draft in place).
  const finishRef = useRef(finishDelete)
  finishRef.current = finishDelete
  useEffect(() => {
    const pending = timers.current
    return () => {
      for (const { timer, draft } of pending.values()) {
        clearTimeout(timer)
        void finishRef.current(draft)
      }
      pending.clear()
    }
  }, [])

  const loading =
    auth.loading || records === null || (signedIn && account === undefined)

  return {
    loading,
    drafts,
    published,
    ownerless,
    deleting: [...deleting.values()],
    failedDelete: failed,
    addToAccount,
    remove,
    undo,
  }
}
