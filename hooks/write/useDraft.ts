'use client'

/**
 * The open draft in the editor: the saving model (`lib/drafts/session`)
 * bound to the page. It opens the draft once the signed-in state is known,
 * keeps the address on `/write/<articleId>` (or `/write/l-<uuid>` while the
 * draft exists only here) without adding history, and stores the draft on
 * every way of leaving: hiding the page, closing it, Close, sign-out.
 * Browser back is never blocked; `beforeunload` asks only while the latest
 * words are on neither this device nor the account.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useConvex } from 'convex/react'
import type { JSONContent } from '@tiptap/core'
import { holdOpen } from '@/lib/drafts/maintenance'
import { newDraftStore, writeStore } from '@/lib/drafts/openStore'
import { OPEN_SLOW_MS } from '@/lib/drafts/openSlow'
import { safeLocalStorage } from '@/lib/drafts/deviceStore'
import { isDeviceId, isServerId, newLocalId } from '@/lib/drafts/record'
import {
  DraftSession,
  type AccountRow,
  type OpenTarget,
} from '@/lib/drafts/session'
import { CONVEX_MUTATION_TIMEOUT_MS } from '@/lib/convexMutationWithTimeout'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'
import { isLeaving, whenSettled } from '@/shell/address'
import { hasAuthToken } from '@/shell/prePaint'
import { replaceAddressInView } from '@/shell/renameAddress'
import { UNLOAD_PROBE } from '@/lib/auth/leaveWhenQuiet'
import { registerReloadHold } from '@/lib/auth/reloadHold'
import { watchDraftSafety } from '@/shell/draftSafety'
import { draftStoredNow } from '@/lib/drafts/storedNow'
import { makeAccountPort } from './accountPort'
import { useCheckCover } from './useCheckCover'

export type DraftAddress =
  | { kind: 'new' }
  | { kind: 'local'; localId: string }
  | { kind: 'account'; serverId: string }

/** How long an open draft waits after the last edit before allowing an
 * automatic retirement reload to proceed. Every edit resets this wait so
 * active typing never loses words. */
export const RELOAD_QUIET_MS = 1_000

/** Upper bound on waiting for a stalled device store to flush after typing
 * pauses during a retirement hold: past this, show the not-saved notice and
 * never silently reload over unsaved words. */
export const FLUSH_WAIT_MS = 2_500

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as {
    tagName?: string
    isContentEditable?: boolean
    readOnly?: boolean
    disabled?: boolean
  }
  if (el.disabled || el.readOnly) return false
  if (el.isContentEditable) return true
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'
}

function isStorageEmpty(): boolean {
  try {
    return !hasAuthToken(window.localStorage)
  } catch {
    return false
  }
}

/** The address of a draft, as the editor writes it. */
export function draftPath(session: {
  serverId: string | null
  localId: string
}): string {
  return `/write/${session.serverId ?? session.localId}`
}

type Auth = {
  loading: boolean
  userId: string | null
  /** A sign-in made in this browser waits for its answer. */
  confirming?: boolean
  /** The server said that the session is over. */
  ended?: boolean
  /** Whose sign-in this browser holds, confirmed or not. */
  holds?: string | null
}

type OpenDraft = Pick<DraftSession, 'record' | 'ownerSignedOut' | 'foreign'>
/** A sign-in check on the open draft, as `useCheckCover` takes it. */
type Check = { runs: boolean; over: boolean }

/** Whether an account's draft waits for its writer to be confirmed. */
function ownDraftCheck(session: OpenDraft | null, auth: Auth): Check {
  const ownerId = session?.record?.ownerId ?? null
  const checking = ownerId !== null && auth.loading
  // The check has ended on someone else, and the draft has not heard yet.
  const settling =
    ownerId !== null &&
    !auth.loading &&
    auth.userId !== ownerId &&
    !session?.ownerSignedOut &&
    !session?.foreign
  const runs = checking || settling
  return {
    runs,
    over:
      runs &&
      (settling ||
        !!auth.ended ||
        (auth.holds !== undefined && auth.holds !== ownerId)),
  }
}

/** The same for the Publish sheet (`usePublish`), and whether the sheet is
 * covered meanwhile. The sheet of a draft without an owner stays: it is where
 * a guest signs up. */
export function useOwnDraftCover(
  session: OpenDraft | null,
  auth: Auth
): { waits: boolean; covered: boolean } {
  const { runs, over } = ownDraftCheck(session, auth)
  return { waits: runs, covered: useCheckCover(runs, over) }
}

/** Whether a draft without an owner must stay covered: from a sign-in made in
 * this browser, here or in another tab, until this draft knows the account it
 * led to. No letter falls between the two. Never for a guest who stays signed
 * out. */
function guestDraftCheck(session: DraftSession | null, auth: Auth): Check {
  const runs =
    !!session &&
    session.record.ownerId === null &&
    (auth.loading || !!auth.confirming || session.signedInAs !== auth.userId)
  // What a signed-in writer types here becomes theirs: never by the hands of
  // someone whose sign-in took its place.
  const writer = session?.signedInAs ?? null
  return {
    runs,
    over:
      runs &&
      writer !== null &&
      (!!auth.ended || (auth.holds !== undefined && auth.holds !== writer)),
  }
}

/** Whether the editor is covered. One clock for both kinds of draft: a guest's
 * draft becomes the writer's own at their first letter, and the check that
 * runs meanwhile is still the same one. */
function useDraftCover(session: DraftSession | null, auth: Auth): boolean {
  const own = ownDraftCheck(session, auth)
  const guest = guestDraftCheck(session, auth)
  return useCheckCover(own.runs || guest.runs, own.over || guest.over)
}

export type DraftHandle = {
  session: DraftSession | null
  /** Rises whenever the session changes what the screen shows. */
  version: number
  /** True while an open draft is covered: a sign-in is being checked and the
   * check can be answered (useCheckCover), or the session is over and the page
   * is about to load again. */
  checking: boolean
  /** True when the latest draft words are confirmed stored on this device. */
  stored: boolean
  /** The draft belongs to another account (or to an account, signed out). */
  hidden: boolean
  /** True only while an automatic retirement reload is deferred until active
   * typing pauses and the words are stored on this device. */
  holdingTyping: boolean
  /** True when a deferred flush timed out with words still unsaved on this
   * device, so the signed-out notice warns instead of reloading silently. */
  saveStalled: boolean
  /** The draft is not open after `OPEN_SLOW_MS`: the device store has not
   * answered (another page of this browser may hold it). The open goes on;
   * the screen says so and offers a way on. */
  slow: boolean
  /** Store and send now, then stop (Close). Resolves once the device has it. */
  close: () => Promise<void>
  /** The account's copy arrived (or changed). */
  accountRow: (row: AccountRow | null) => void
  /** The editor must show another version of the text. */
  onReplace: (handler: (doc: JSONContent, title: string) => void) => void
}

/**
 * How long a save may take before the status says the account does not
 * have it yet (the save itself is kept and awaited). The browser suite
 * shortens it with `NEXT_PUBLIC_WRITE_SAVE_TIMEOUT_MS`; otherwise 30 s,
 * the app's limit for any mutation.
 */
function saveTimeoutMs(): number {
  const set = Number(process.env.NEXT_PUBLIC_WRITE_SAVE_TIMEOUT_MS)
  return Number.isFinite(set) && set > 0 ? set : CONVEX_MUTATION_TIMEOUT_MS
}

/**
 * The draft to open, for a page drawn as `new` or as a draft of this device:
 * the one the address bar names, if it names one. After a rename in place
 * (shell/address.ts), Back or Forward to that history entry draws the page
 * from the router's saved tree, which still has the first address. The bar
 * has the draft's own: opening `new` would start an empty draft in its
 * place, and a draft without an owner that a signed-in writer changed would
 * show without their words, which are in a draft of their own.
 */
export function addressInBar(
  address: DraftAddress,
  pathname: string
): DraftAddress {
  if (address.kind === 'account') return address
  const match = /^\/write\/([^/]+)$/.exec(pathname)
  const id = match ? decodeURIComponent(match[1]!) : null
  // Checked in the page's order: `new` would also read as an article id.
  if (!id || id === 'new') return address
  if (isDeviceId(id)) return { kind: 'local', localId: id }
  if (isServerId(id)) return { kind: 'account', serverId: id }
  return address
}

/** `fresh`: the new id was not opened before, so nothing is stored under
 * it. */
function openTarget(
  address: DraftAddress,
  newId: string,
  fresh: boolean
): OpenTarget {
  if (address.kind === 'account')
    return { kind: 'account', serverId: address.serverId }
  if (address.kind === 'new') return { kind: 'local', localId: newId, fresh }
  return { kind: 'local', localId: address.localId }
}

/** What the editor screen shows of a session, as one value. */
export function screenKey(session: DraftSession | null): string {
  if (!session) return ''
  return JSON.stringify([
    session.status,
    session.notice,
    session.held,
    session.locked,
    session.foreign,
    session.loading,
    session.rowTrouble,
    session.localId,
    session.serverId,
    session.record.ownerId,
    session.signedInAs,
    session.refusedForAnother,
    session.record.shareLine?.text ?? null,
    session.record.shareLine?.startOffset ?? null,
    session.record.shareLine?.occurrences ?? null,
    session.needsLeaveGuard,
  ])
}

export function useDraft(address: DraftAddress, auth: Auth): DraftHandle {
  const convex = useConvex()
  const account = useMemo(
    () => (auth.userId ? makeAccountPort(convex, auth.userId) : null),
    [convex, auth.userId]
  )
  const [session, setSession] = useState<DraftSession | null>(null)
  const [version, setVersion] = useState(0)
  const [holdingTyping, setHoldingTyping] = useState(false)
  const [saveStalled, setSaveStalled] = useState(false)
  const holdingRef = useRef(false)
  const saveStalledRef = useRef(false)
  const replaceRef = useRef<(doc: JSONContent, title: string) => void>(() => {})
  const sessionRef = useRef<DraftSession | null>(null)
  // A new draft's id is made once, before anything is stored.
  const newId = useRef<string>('')
  if (!newId.current) newId.current = newLocalId()
  const newIdOpened = useRef(false)

  // The screen re-renders when what it shows changes (the status, a
  // notice, the draft's id), not at every keystroke: the words are in the
  // editor, and what counts them listens for themselves.
  const shown = useRef('')
  const bump = useCallback(() => {
    const key = screenKey(sessionRef.current)
    if (key === shown.current) return
    shown.current = key
    setVersion((v) => v + 1)
  }, [])
  const addressKey =
    address.kind === 'account'
      ? `a:${address.serverId}`
      : address.kind === 'local'
        ? `l:${address.localId}`
        : 'new'

  // Open once the signed-in state is first known, and once per address:
  // signing in later is passed on below, never a second session for the
  // same draft (two sessions would each create the draft in the account).
  const openedFor = useRef<string | null>(null)
  const [settled, setSettled] = useState(0)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (auth.loading || openedFor.current === addressKey) return
    // A navigation is under way (Back, a link): the address bar may name
    // the entry the person is going to, not this page. Open when it ends,
    // if this page is still drawn: it was cancelled, or it arrived here.
    if (isLeaving()) {
      // Not when the page opened meanwhile by another way: a re-run then
      // would cancel that open.
      whenSettled(() => {
        if (openedFor.current !== addressKey) setSettled((n) => n + 1)
      })
      return
    }
    openedFor.current = addressKey
    let cancelled = false
    // Read now, before any wait: a Back during the wait would show the
    // previous entry's address to this page as it leaves.
    const target = addressInBar(address, window.location.pathname)
    const fresh = target.kind === 'new' && !newIdOpened.current
    if (target.kind === 'new') newIdOpened.current = true
    const slowTimer = window.setTimeout(() => {
      if (!cancelled) setSlow(true)
    }, OPEN_SLOW_MS)
    void (async () => {
      // A new draft reads nothing stored: it opens as soon as the store
      // does, whatever another page of this browser is writing.
      const store = fresh ? await newDraftStore() : await writeStore()
      const opened = await DraftSession.open(
        {
          store,
          userId: auth.userId,
          account,
          storage: safeLocalStorage(),
          sources: deploymentSources(),
          timeoutMs: saveTimeoutMs(),
          onChange: bump,
          onReplace: (doc, title) => replaceRef.current(doc, title),
          // Marked open in this tab until its last save has settled, after
          // leaving too, so the desk never sends it a second time.
          hold: holdOpen,
        },
        openTarget(target, newId.current, fresh)
      )
      window.clearTimeout(slowTimer)
      if (cancelled) {
        void opened.close()
        return
      }
      setSlow(false)
      const previous = sessionRef.current
      sessionRef.current = opened
      setSession(opened)
      if (previous) void previous.close()
    })()
    return () => {
      cancelled = true
      window.clearTimeout(slowTimer)
    }
    // Opens once per address; sign-in and sign-out are passed on below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addressKey, auth.loading, settled])

  // Sign-in, sign-out and session re-check while the draft is open. Signing
  // out or checking an ended session stores the draft on this device at once
  // and pauses account sync so no autosave or claim starts while covered.
  useEffect(() => {
    if (!session) return
    if (auth.loading) {
      // Its writer's still, with no account to send to. Not a draft that is
      // not shown now (another person's, or its writer signed out): a check
      // is no reason to bring its words into the page. One without an owner
      // is only stored.
      if (session.record.ownerId !== null && !session.foreign)
        session.setAccount(session.record.ownerId, null)
      session.pageHidden()
      void session.flushDevice()
      return
    }
    if (!auth.userId) void session.flushDevice()
    session.setAccount(auth.userId, account)
  }, [session, auth.loading, auth.userId, account])

  // The address follows the draft: /write/<articleId> once the account has
  // it, /write/l-<uuid> before. The same page view to the shell: no new
  // history entry, open sheets stay open, the reading faces do not change.
  // Include `version` in the deps: `path` reads mutable fields on `session`,
  // so a bailed-out render while `serverId` is already set and before `bump`
  // runs can record the new `path` in React's effect deps without firing the
  // effect; `version` advances on the committed render and still runs it.
  const path = session && !session.loading ? draftPath(session) : null
  useEffect(() => {
    if (!path || window.location.pathname === path) return
    replaceAddressInView(path)
  }, [path, version])

  // Every way of leaving stores the draft on this device first.
  useEffect(() => {
    if (!session) return
    let composing = false
    let unmounted = false
    let flushingReload = false
    let pendingReload: (() => void) | null = null
    let reloadTimer: number | null = null
    let flushTimer: number | null = null
    let flushSeq = 0
    let lastRev = session.record?.rev ?? 0
    let lastEditAt = 0

    /** Whether a letter being composed holds the page. Not in an account's
     * draft: it is covered by then, and the end of the letter may never come.
     * What was composed is in the draft already. */
    const composes = () => composing && !session.record?.ownerId

    const clearReloadTimer = () => {
      if (reloadTimer !== null) {
        window.clearTimeout(reloadTimer)
        reloadTimer = null
      }
    }

    const clearFlushTimer = () => {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer)
        flushTimer = null
      }
      flushSeq += 1
      flushingReload = false
    }

    const finishHold = (proceed: (() => void) | null, stalled = false) => {
      holdingRef.current = false
      if (stalled) saveStalledRef.current = true
      try {
        flushSync(() => {
          if (stalled) setSaveStalled(true)
          setHoldingTyping(false)
        })
      } catch {
        if (stalled) setSaveStalled(true)
        setHoldingTyping(false)
      }
      proceed?.()
    }

    const scheduleDeferredReload = () => {
      clearReloadTimer()
      clearFlushTimer()
      if (!pendingReload || composes() || unmounted) return
      reloadTimer = window.setTimeout(() => {
        reloadTimer = null
        if (!pendingReload || composes() || unmounted) return
        const safe = session.pageHidden()
        if (safe) {
          const proceed = pendingReload
          pendingReload = null
          finishHold(proceed)
          return
        }
        if (flushingReload) return
        flushingReload = true
        const seq = ++flushSeq
        const settleFlush = () => {
          if (
            seq !== flushSeq ||
            unmounted ||
            !pendingReload ||
            composes() ||
            reloadTimer !== null
          )
            return
          clearFlushTimer()
          const nowSafe = session.pageHidden() || !session.needsLeaveGuard
          const proceed = pendingReload
          pendingReload = null
          if (nowSafe) {
            finishHold(proceed)
            return
          }
          // Device store did not confirm these words within the bounded wait:
          // leave the hold and show the not-saved notice without reloading
          // silently over unsaved words.
          finishHold(null, true)
        }
        flushTimer = window.setTimeout(settleFlush, FLUSH_WAIT_MS)
        void session.flushDevice().finally(settleFlush)
      }, RELOAD_QUIET_MS)
    }

    const noteEdit = () => {
      lastEditAt = Date.now()
      if (pendingReload) scheduleDeferredReload()
    }
    const onInputEvent = (event: Event) => {
      if (isEditableTarget(event.target)) noteEdit()
    }
    const onCompositionStart = () => {
      composing = true
      lastEditAt = Date.now()
      if (!composes()) return
      clearReloadTimer()
      clearFlushTimer()
    }
    const onCompositionUpdate = () => {
      lastEditAt = Date.now()
    }
    const onCompositionEnd = () => {
      composing = false
      lastEditAt = Date.now()
      if (pendingReload) scheduleDeferredReload()
    }
    const unsubscribe =
      session.subscribe?.(() => {
        const rev = session.record?.rev ?? 0
        if (rev !== lastRev) {
          lastRev = rev
          noteEdit()
        }
        if (saveStalledRef.current && !session.needsLeaveGuard) {
          saveStalledRef.current = false
          setSaveStalled(false)
        }
      }) ?? (() => {})
    const releaseHold = registerReloadHold((proceed, options) => {
      if (options?.anotherAccount) {
        clearReloadTimer()
        clearFlushTimer()
        pendingReload = null
        const safe = session.pageHidden()
        if (holdingRef.current || !safe) {
          holdingRef.current = false
          if (!safe) saveStalledRef.current = true
          try {
            flushSync(() => {
              if (!safe) setSaveStalled(true)
              setHoldingTyping(false)
            })
          } catch {
            if (!safe) setSaveStalled(true)
            setHoldingTyping(false)
          }
        }
        return false
      }
      const editable =
        !session.locked && !session.held && session.status?.kind !== 'gone'
      if (!editable) return false
      if (document.visibilityState === 'hidden' && session.pageHidden())
        return false
      const activelyEditing =
        composing ||
        session.needsLeaveGuard ||
        (lastEditAt > 0 && Date.now() - lastEditAt <= RELOAD_QUIET_MS)
      if (!activelyEditing) return false
      holdingRef.current = true
      setHoldingTyping(true)
      pendingReload = proceed
      scheduleDeferredReload()
      return true
    })

    const hidden = () => {
      if (document.visibilityState !== 'hidden') return
      const safe = session.pageHidden()
      if (pendingReload && safe) {
        clearReloadTimer()
        clearFlushTimer()
        const proceed = pendingReload
        pendingReload = null
        finishHold(proceed)
      }
    }
    const pagehide = () => session.pageHidden()
    const beforeunload = (event: BeforeUnloadEvent) => {
      if (UNLOAD_PROBE in event) {
        if (session.needsLeaveGuard) event.preventDefault()
        return
      }
      const safe = session.pageHidden()
      if (!safe || session.needsLeaveGuard) {
        event.preventDefault()
        // Older browsers need a value to show their prompt.
        event.returnValue = ''
      }
    }
    const online = () => session.retryNow()
    // A notice that asks for a reload may say "Your draft is saved" only
    // when the latest words are stored now: on this device or the account.
    const unwatch = watchDraftSafety(() => draftStoredNow(session))
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', pagehide)
    window.addEventListener('beforeunload', beforeunload)
    window.addEventListener('online', online)
    window.addEventListener('beforeinput', onInputEvent, true)
    window.addEventListener('input', onInputEvent, true)
    window.addEventListener('compositionstart', onCompositionStart, true)
    window.addEventListener('compositionupdate', onCompositionUpdate, true)
    window.addEventListener('compositionend', onCompositionEnd, true)
    return () => {
      unmounted = true
      holdingRef.current = false
      clearReloadTimer()
      clearFlushTimer()
      releaseHold()
      unsubscribe()
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', pagehide)
      window.removeEventListener('beforeunload', beforeunload)
      window.removeEventListener('online', online)
      window.removeEventListener('beforeinput', onInputEvent, true)
      window.removeEventListener('input', onInputEvent, true)
      window.removeEventListener('compositionstart', onCompositionStart, true)
      window.removeEventListener('compositionupdate', onCompositionUpdate, true)
      window.removeEventListener('compositionend', onCompositionEnd, true)
      unwatch()
      // Leaving the editor inside the app (back, a link): store and send.
      session.pageHidden()
      void session.close()
      if (pendingReload) {
        const proceed = pendingReload
        pendingReload = null
        // Wait a turn so client-side navigation to /signin completes its URL
        // update. When storage is empty, SignInPage owns the single reload;
        // when another account's token is stored, proceed reloads cleanly.
        window.setTimeout(() => {
          const p = window.location.pathname
          const signInOwnsReload = p === '/signin' && isStorageEmpty()
          if (!signInOwnsReload && !p.startsWith('/signin/')) proceed()
        }, 0)
      }
    }
  }, [session])

  const close = useCallback(async () => {
    const current = sessionRef.current
    if (current) await current.close()
  }, [])

  const accountRow = useCallback(
    (row: AccountRow | null) => {
      void session?.applyAccountRow(row)
    },
    [session]
  )

  const onReplace = useCallback(
    (handler: (doc: JSONContent, title: string) => void) => {
      replaceRef.current = handler
    },
    []
  )

  const holding = holdingTyping || holdingRef.current
  const covered = useDraftCover(session, auth)
  // `holding` only keeps the page until the last words are stored. Nobody
  // types on in an account's draft: the writer's sign-in is over, and who is
  // at the keyboard is not known.
  const checking = covered || (holding && !!session?.record?.ownerId)
  const stalled = saveStalled && !!session?.needsLeaveGuard
  const stored =
    !stalled &&
    session?.status?.kind !== 'not-saved' &&
    !session?.needsLeaveGuard
  return {
    session,
    version,
    checking,
    stored,
    hidden: !!session?.foreign && !(session.ownerSignedOut && holding),
    holdingTyping: holding,
    saveStalled: stalled,
    slow: slow && !session,
    close,
    accountRow,
    onReplace,
  }
}
