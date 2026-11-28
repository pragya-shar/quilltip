'use client'

/**
 * The desk's data and actions: the account's drafts and published articles
 * (`write.desk`, bounded, no article bodies), this device's drafts (read
 * after first paint), adding signed-out drafts to the account on the
 * writer's tap, and delete with a short Undo (`lib/drafts/deleteQueue`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useConvex, useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { buildArticlePublicPath } from '@/lib/articles/public-url'
import { DeleteQueue, type DeletePhase } from '@/lib/drafts/deleteQueue'
import type { DraftRecord } from '@/lib/drafts/record'
import { deskDrafts, type DeskDraft } from '@/lib/drafts/desk'

/** How long a deleted draft can be brought back before it goes. */
export const UNDO_MS = 5_000

export type PublishedRow = {
  id: string
  title: string
  href: string | null
  at: number
}

export type DeletingDraft = { draft: DeskDraft; phase: DeletePhase }

type Auth = { loading: boolean; userId: string | null }

async function deviceList(): Promise<DraftRecord[]> {
  const [{ writeStore }, { deviceRecords }, { safeLocalStorage }] =
    await Promise.all([
      import('@/lib/drafts/openStore'),
      import('@/lib/drafts/maintenance'),
      import('@/lib/drafts/deviceStore'),
    ])
  return deviceRecords(await writeStore(), safeLocalStorage())
}

export function useDrafts(auth: Auth) {
  const convex = useConvex()
  const signedIn = !auth.loading && auth.userId !== null
  const desk = useQuery(api.write.desk, signedIn ? {} : 'skip')
  const [records, setRecords] = useState<DraftRecord[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [deleteVersion, setDeleteVersion] = useState(0)

  const reload = useCallback(async () => {
    setRecords(await deviceList())
  }, [])

  // This device's drafts, after first paint; then, signed in, tidy the
  // store and send any words a closed tab left only here.
  useEffect(() => {
    if (auth.loading) return
    let cancelled = false
    void (async () => {
      const [
        { writeStore },
        maintenance,
        { sendWaitingDrafts },
        storage,
        { makeAccountPort, makeRowReader },
      ] = await Promise.all([
        import('@/lib/drafts/openStore'),
        import('@/lib/drafts/maintenance'),
        import('@/lib/drafts/session'),
        import('@/lib/drafts/deviceStore'),
        import('./accountPort'),
      ])
      const store = await writeStore()
      if (cancelled) return
      const local = storage.safeLocalStorage()
      setRecords(await maintenance.deviceRecords(store, local))
      if (!auth.userId) return
      const open = await maintenance.openDraftIds()
      await sendWaitingDrafts({
        store,
        userId: auth.userId,
        account: makeAccountPort(convex, auth.userId),
        readRow: makeRowReader(convex, auth.userId),
        open,
        storage: local,
      })
      await maintenance.pruneRecords(store, auth.userId, open)
      if (!cancelled) setRecords(await maintenance.deviceRecords(store, local))
    })()
    return () => {
      cancelled = true
    }
  }, [auth.loading, auth.userId, convex])

  // The earlier editor's backup shows once the account lists its article
  // as this writer's (a draft or a published article); until then nobody
  // sees it.
  useEffect(() => {
    const userId = auth.userId
    if (!signedIn || !desk || !records || !userId) return
    const ids = new Set([
      ...desk.drafts.map((d) => d._id as string),
      ...desk.published.map((a) => a._id as string),
    ])
    if (
      !records.some(
        (r) => r.awaitsOwner !== undefined && ids.has(r.awaitsOwner)
      )
    )
      return
    let cancelled = false
    void (async () => {
      const [{ writeStore }, { claimBackups }] = await Promise.all([
        import('@/lib/drafts/openStore'),
        import('@/lib/drafts/maintenance'),
      ])
      await claimBackups(await writeStore(), userId, ids)
      // Read again even if another read already claimed them: this list
      // still shows them waiting.
      if (!cancelled) await reload()
    })()
    return () => {
      cancelled = true
    }
  }, [signedIn, desk, records, auth.userId, reload])

  /** Deletes for good: the account first; the words leave this device
   * only once the account has deleted. */
  const finishDelete = useCallback(
    async (draft: DeskDraft) => {
      const [{ writeStore }, { clearEmergency, safeLocalStorage }] =
        await Promise.all([
          import('@/lib/drafts/openStore'),
          import('@/lib/drafts/deviceStore'),
        ])
      const store = await writeStore()
      try {
        if (draft.serverId)
          await convex.mutation(api.articles.deleteArticle, {
            id: draft.serverId as Id<'articles'>,
          })
        for (const record of await store.list())
          if (
            record.localId === draft.localId ||
            (draft.serverId && record.serverId === draft.serverId)
          )
            await store.remove(record.localId)
        if (draft.localId) clearEmergency(draft.localId, safeLocalStorage())
        setFailed(null)
      } catch {
        setFailed(draft.title || 'Untitled')
      } finally {
        await reload()
      }
    },
    [convex, reload]
  )

  const finishRef = useRef(finishDelete)
  useEffect(() => {
    finishRef.current = finishDelete
  }, [finishDelete])
  const [queue] = useState(
    () =>
      new DeleteQueue<DeskDraft>({
        undoMs: UNDO_MS,
        finish: (draft) => finishRef.current(draft),
        onChange: () => setDeleteVersion((v) => v + 1),
      })
  )
  // Leaving the desk during the Undo window deletes as promised (closing
  // the page instead leaves the draft in place).
  useEffect(() => () => queue.flush(), [queue])

  const deleting: DeletingDraft[] = useMemo(
    () => queue.list().map(({ item, phase }) => ({ draft: item, phase })),
    // The queue says when it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queue, deleteVersion]
  )

  const drafts = useMemo(() => {
    const rows = deskDrafts(
      signedIn ? desk?.drafts : [],
      records ?? [],
      auth.userId
    )
    const going = new Set(deleting.map((d) => d.draft.key))
    return rows.filter((row) => !going.has(row.key))
  }, [desk, records, auth.userId, signedIn, deleting])

  const published: PublishedRow[] = useMemo(
    () =>
      (desk?.published ?? []).map((a) => ({
        id: a._id,
        title: a.title,
        href:
          a.authorUsername && a.slug
            ? buildArticlePublicPath(a.authorUsername, a.slug)
            : null,
        at: a.publishedAt ?? 0,
      })),
    [desk]
  )

  /** Drafts written signed out on this browser, while signed in. */
  const ownerless = useMemo(
    () => (signedIn ? drafts.filter((d) => d.ownerless) : []),
    [drafts, signedIn]
  )

  const addToAccount = useCallback(async () => {
    if (!auth.userId) return
    const [
      { writeStore },
      { DraftSession },
      { safeLocalStorage },
      { makeAccountPort },
    ] = await Promise.all([
      import('@/lib/drafts/openStore'),
      import('@/lib/drafts/session'),
      import('@/lib/drafts/deviceStore'),
      import('./accountPort'),
    ])
    const store = await writeStore()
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

  const remove = useCallback((draft: DeskDraft) => queue.remove(draft), [queue])
  const undo = useCallback((key: string) => queue.undo(key), [queue])

  const loading =
    auth.loading || records === null || (signedIn && desk === undefined)

  return {
    loading,
    drafts,
    published,
    ownerless,
    deleting,
    failedDelete: failed,
    addToAccount,
    remove,
    undo,
  }
}
