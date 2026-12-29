'use client'

/**
 * The desk's data and actions: the account's drafts and published articles
 * (paged summary rows, `deskQueries.ts`; Show more loads the next page, so
 * nothing the writer has is out of reach), this device's drafts (read
 * after first paint), adding signed-out drafts to the account on the
 * writer's tap, and delete with a short Undo (`lib/drafts/deleteQueue`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useConvex, usePaginatedQuery } from 'convex/react'
import { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'
import { buildArticlePublicPath } from '@/lib/articles/public-url'
import { showToast } from '@/system/toast'
import { DeleteQueue, type DeletePhase } from '@/lib/drafts/deleteQueue'
import { OPEN_SLOW_MS } from '@/lib/drafts/openSlow'
import type { DeskDevice } from './deskDevice'
import { draftIdOf, type DraftRecord } from '@/lib/drafts/record'
import { deskDrafts, type DeskDraft } from '@/lib/drafts/desk'
import { markDraftsHere } from '@/lib/drafts/draftsHere'
import type { DeskTips } from '@/lib/drafts/deskTips'
import type { NotAdded } from '@/lib/drafts/notAdded'
import { DESK_PAGE, deskDraftsQuery, deskPublishedQuery } from './deskQueries'

/** How long a deleted draft can be brought back before it goes. */
export const UNDO_MS = 5_000

/** The longest the desk holds the account's list while it sends drafts
 * kept only on this device (a slow connection never hides new rows). */
const HOLD_MS = 2_000

export type PublishedRow = {
  id: string
  title: string
  href: string | null
  at: number
  tips: DeskTips
}

export type DeletingDraft = { draft: DeskDraft; phase: DeletePhase }

type Auth = { loading: boolean; userId: string | null }

async function deviceList(device: DeskDevice): Promise<DraftRecord[]> {
  const { writeStore, deviceRecords, safeLocalStorage } = device
  return deviceRecords(await writeStore(), safeLocalStorage())
}

/**
 * `device`: this device's side of the desk (hooks/write/deskDevice.ts), once
 * it has loaded; null until then.
 */
export function useDrafts(auth: Auth, device: DeskDevice | null) {
  const convex = useConvex()
  const signedIn = !auth.loading && auth.userId !== null
  const draftPages = usePaginatedQuery(
    deskDraftsQuery,
    signedIn ? {} : 'skip',
    { initialNumItems: DESK_PAGE }
  )
  const publishedPages = usePaginatedQuery(
    deskPublishedQuery,
    signedIn ? {} : 'skip',
    { initialNumItems: DESK_PAGE }
  )
  // The account's rows loaded so far; undefined until the first page.
  const liveDrafts =
    signedIn && draftPages.status !== 'LoadingFirstPage'
      ? draftPages.results
      : undefined
  // While the desk sends drafts kept only on this device, the account's
  // list is shown as it was before: the account's new row and this
  // device's record of it change together, so a draft is never shown
  // twice in between.
  const latestDrafts = useRef(liveDrafts)
  useEffect(() => {
    latestDrafts.current = liveDrafts
  })
  const [heldDrafts, setHeldDrafts] = useState<{
    rows: typeof liveDrafts
  } | null>(null)
  const accountDrafts = heldDrafts ? heldDrafts.rows : liveDrafts
  const accountPublished =
    signedIn && publishedPages.status !== 'LoadingFirstPage'
      ? publishedPages.results
      : undefined
  const [records, setRecords] = useState<DraftRecord[] | null>(null)
  // This device's drafts have not come after OPEN_SLOW_MS.
  const [deviceSlow, setDeviceSlow] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  // The writer's own draft being added (its id here), and the drafts that
  // the last press did not add.
  const [adding, setAdding] = useState<string | null>(null)
  const [notAdded, setNotAdded] = useState<readonly NotAdded[]>([])
  const [deleteVersion, setDeleteVersion] = useState(0)

  const reload = useCallback(async () => {
    if (device) setRecords(await deviceList(device))
  }, [device])

  // This device's drafts, after first paint; then, signed in, tidy the
  // store and send any words a closed tab left only here.
  useEffect(() => {
    if (auth.loading || !device) return
    let cancelled = false
    const slow = setTimeout(() => setDeviceSlow(true), OPEN_SLOW_MS)
    void (async () => {
      const { writeStore, sendWaitingDrafts, makeAccountPort, makeRowReader } =
        device
      const store = await writeStore()
      if (cancelled) return
      const local = device.safeLocalStorage()
      const listed = await device.deviceRecords(store, local)
      clearTimeout(slow)
      setDeviceSlow(false)
      setRecords(listed)
      // For the next visit's first paint: what the desk shows signed out.
      markDraftsHere(local, deskDrafts([], listed, null).length > 0)
      if (!auth.userId) return
      const open = await device.openDraftIds()
      // Held only once the account's first page is here (the desk never
      // waits on the sends to show), and for at most HOLD_MS.
      const shown = latestDrafts.current
      if (shown) setHeldDrafts({ rows: shown })
      const release = setTimeout(() => setHeldDrafts(null), HOLD_MS)
      try {
        await sendWaitingDrafts({
          store,
          userId: auth.userId,
          account: makeAccountPort(convex, auth.userId),
          readRow: makeRowReader(convex, auth.userId),
          open,
          storage: local,
        })
        await device.pruneRecords(store, auth.userId, open)
      } finally {
        // This device's records, read again whatever the sends did, in
        // the same render as the account's list let go.
        const after = await device.deviceRecords(store, local)
        clearTimeout(release)
        if (!cancelled) setRecords(after)
        setHeldDrafts(null)
      }
    })()
    return () => {
      cancelled = true
      clearTimeout(slow)
    }
  }, [auth.loading, auth.userId, convex, device])

  // The earlier editor's backup shows once the account lists its article
  // as this writer's (a draft or a published article, in the rows loaded so
  // far); until then nobody sees it.
  useEffect(() => {
    const userId = auth.userId
    if (!signedIn || !accountDrafts || !accountPublished) return
    if (!records || !userId || !device) return
    const ids = new Set([
      ...accountDrafts.map((d) => d._id as string),
      ...accountPublished.map((a) => a._id as string),
    ])
    if (
      !records.some(
        (r) => r.awaitsOwner !== undefined && ids.has(r.awaitsOwner)
      )
    )
      return
    let cancelled = false
    void (async () => {
      const { writeStore, claimBackups } = device
      await claimBackups(await writeStore(), userId, ids)
      // Read again even if another read already claimed them: this list
      // still shows them waiting.
      if (!cancelled) await reload()
    })()
    return () => {
      cancelled = true
    }
  }, [
    signedIn,
    accountDrafts,
    accountPublished,
    records,
    auth.userId,
    reload,
    device,
  ])

  /** Deletes for good: the account first; the words leave this device
   * only once the account has deleted. */
  const finishDelete = useCallback(
    async (draft: DeskDraft) => {
      if (!device) return
      const { writeStore, removeDeleted, safeLocalStorage } = device
      const store = await writeStore()
      try {
        if (draft.serverId)
          await convex.mutation(api.articles.deleteArticle, {
            id: draft.serverId as Id<'articles'>,
          })
        await removeDeleted(store, safeLocalStorage(), draft)
        setFailed(null)
      } catch {
        setFailed(draft.title || 'Untitled')
      } finally {
        await reload()
      }
    },
    [convex, reload, device]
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
    // The account may list a draft being added before this device has heard
    // so: one row until then, the one that says it is being added.
    const added = adding === null ? null : draftIdOf(adding)
    const rows = deskDrafts(
      signedIn
        ? accountDrafts?.filter((d) => added === null || d.clientId !== added)
        : [],
      records ?? [],
      auth.userId
    )
    const going = new Set(deleting.map((d) => d.draft.key))
    return rows.filter((row) => !going.has(row.key))
  }, [accountDrafts, records, auth.userId, signedIn, deleting, adding])

  const published: PublishedRow[] = useMemo(
    () =>
      (accountPublished ?? []).map((a) => ({
        id: a._id,
        title: a.title,
        href:
          a.authorUsername && a.slug
            ? buildArticlePublicPath(a.authorUsername, a.slug)
            : null,
        at: a.publishedAt ?? 0,
        tips: a.tips,
      })),
    [accountPublished]
  )

  /** Drafts written signed out on this browser, while signed in. What the
   * writer wrote signed in is added on its own (`addOwn`). */
  const ownerless = useMemo(
    () => (signedIn ? drafts.filter((d) => d.ownerless && !d.own) : []),
    [drafts, signedIn]
  )

  /** Adds the drafts the writer chose, as the desk showed them: one that has
   * changed since, or is gone, stays as it is, and the desk says so. */
  const addToAccount = useCallback(
    async (chosen: readonly DeskDraft[]) => {
      const { userId } = auth
      if (!userId || !device) return
      const { addChosen, writeStore, safeLocalStorage, makeAccountPort } =
        device
      setNotAdded([])
      const ids = new Set(chosen.map((d) => d.localId))
      const missed = await addChosen(
        {
          store: await writeStore(),
          userId,
          account: makeAccountPort(convex, userId),
          storage: safeLocalStorage(),
        },
        (records ?? []).filter((r) => ids.has(r.localId))
      )
      await reload()
      setNotAdded(missed)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [auth.userId, convex, records, reload, device]
  )

  /** Adds one draft that this writer wrote signed in, on their tap. */
  const addOwn = useCallback(
    async (draft: DeskDraft) => {
      const { userId } = auth
      if (!userId || !device || !draft.localId || adding !== null) return
      const { writeStore, DraftSession, safeLocalStorage, makeAccountPort } =
        device
      setNotAdded([])
      setAdding(draft.localId)
      let added = false
      try {
        const session = await DraftSession.open(
          {
            store: await writeStore(),
            userId,
            account: makeAccountPort(convex, userId),
            storage: safeLocalStorage(),
          },
          { kind: 'local', localId: draft.localId }
        )
        added = await session.addToAccount({ forAccount: userId })
        await session.settled()
        await session.close()
      } finally {
        await reload()
        setAdding(null)
        if (added) showToast({ title: 'Added to your account', tone: 'done' })
        else
          setNotAdded([
            { title: draft.title.trim() || 'Untitled', why: 'kept' },
          ])
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [auth.userId, convex, reload, device, adding]
  )

  const remove = useCallback((draft: DeskDraft) => queue.remove(draft), [queue])
  const undo = useCallback((key: string) => queue.undo(key), [queue])

  const loading =
    auth.loading ||
    records === null ||
    (signedIn && (!accountDrafts || !accountPublished))

  /** Show more: the next page of each list, while there is one. */
  const more = (pages: {
    status: string
    loadMore: (numItems: number) => void
  }) =>
    pages.status === 'CanLoadMore' || pages.status === 'LoadingMore'
      ? {
          loading: pages.status === 'LoadingMore',
          load: () => pages.loadMore(DESK_PAGE),
        }
      : null

  return {
    loading,
    /** Loading, and this device's drafts have not come after
     * OPEN_SLOW_MS: the store does not answer. */
    deviceSlow: deviceSlow && records === null,
    drafts,
    published,
    moreDrafts: more(draftPages),
    morePublished: more(publishedPages),
    ownerless,
    deleting,
    failedDelete: failed,
    addToAccount,
    /** This draft is being added now. A draft with no copy on this device
     * has no id here: it is in the account already. */
    isAdding: (draft: DeskDraft) => adding !== null && draft.localId === adding,
    notAdded,
    addOwn,
    remove,
    undo,
  }
}
