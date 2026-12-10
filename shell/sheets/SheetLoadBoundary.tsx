'use client'

import { Component, createRef, useLayoutEffect, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { focusDestination } from '@/system/inputModality'
import { draftSaved } from '../draftSafety'
import {
  classifyFailure,
  failureName,
  isChunkError,
  SHEET_RETRY_MS,
  type FailureKind,
} from './loadFailure'

type Props = {
  children: ReactNode
  onRetry: () => void
  /** The declared sheet's id, for the console. */
  sheet?: string
  /** Opened after something was sent: never says "Nothing was sent". */
  afterSend?: boolean
  /** Whether the body has been on screen in this attempt. Unknown counts
   * as yes, so "Nothing was sent" is said only when it is known. */
  bodyCommitted?: () => boolean
  /** Whether the failure is the load's: the body's code never arrived. */
  loadFailed: (error: unknown) => boolean
  /** Asked before the one try by itself (code that did not arrive, online):
   * true once per open. Without it, no try by itself. */
  retryOnce?: () => boolean
  /** Told when the code did not arrive, so the next open loads afresh. */
  onLoadFailed?: () => void
}

type State = {
  failed: boolean
  error: unknown
  kind: FailureKind | null
  /** The body had been on screen before it threw. */
  committed: boolean
  /** On the write desk: the draft's latest words are stored (checked
   * before the notice says so). */
  saved: boolean
}

/** Rendered after the sheet's body in the same Suspense boundary: its
 * layout effect runs once the body is on screen, before any of the
 * body's own effects can send anything. */
export function BodyCommitted({ onCommit }: { onCommit: () => void }) {
  useLayoutEffect(onCommit, [onCommit])
  return null
}

/** The title of the sheet or panel around `from`: where focus goes when
 * the notice it held goes away. */
function frameTitle(from: Element): HTMLElement | null {
  const inDialog = from
    .closest('dialog')
    ?.querySelector<HTMLElement>('[data-modal-title]')
  if (inDialog) return inDialog
  const id = from.closest('[aria-labelledby]')?.getAttribute('aria-labelledby')
  return id ? document.getElementById(id) : null
}

/**
 * A sheet whose code did not load, or whose body threw, says so inside the
 * sheet, never blank, and says why (shell/sheets/loadFailure):
 * - offline: "You’re offline", Try again, and a try by itself when the
 *   connection comes back (code that did not arrive online is tried once
 *   more first);
 * - the code gone from the server (an earlier version's page): "Quilltip has
 *   been updated", Reload; on the write desk "Your draft is saved" when the
 *   draft's latest words are stored at that moment;
 * - the code did not arrive otherwise: "This did not load", Try again;
 * - the body threw: "This part did not open" before it was ever on screen,
 *   "This part stopped working" after (it may have sent something).
 * "Nothing was sent" is said only where it is true: never for a body that
 * was on screen, nor for a sheet opened after a send (a receipt).
 * The notice carries `data-error` (kind:error name) for test notes.
 */
export class SheetLoadBoundary extends Component<Props, State> {
  override state: State = {
    failed: false,
    error: null,
    kind: null,
    committed: false,
    saved: false,
  }
  private live = true
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The placeholder or the notice, whichever is drawn. */
  private node = createRef<HTMLDivElement>()

  /** Closing (a sheet or the Balance panel keeps `data-closing` for its
   * exit) or gone: a try by itself would draw the body afresh, running its
   * opening effects, inside a sheet the person closed. */
  private closing(): boolean {
    const node = this.node.current
    if (!node || !node.isConnected) return true
    const dialog = node.closest('dialog')
    return Boolean(node.closest('[data-closing]')) || (!!dialog && !dialog.open)
  }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { failed: true, error, kind: null }
  }

  override componentDidCatch(error: unknown) {
    const committed = this.props.bodyCommitted?.() ?? true
    const loadFailed = this.props.loadFailed(error)
    if (loadFailed) this.props.onLoadFailed?.()
    // Code that did not arrive while online is tried once more after a
    // wait, before the sheet says anything (it stays busy meanwhile).
    if (
      loadFailed &&
      isChunkError(error) &&
      navigator.onLine &&
      this.props.retryOnce?.()
    ) {
      // Said in the console all the same, so a load that failed once and
      // then arrived is not lost from the record.
      console.warn(
        `A sheet did not load (${failureName('retry', error)}${this.props.sheet ? `, ${this.props.sheet}` : ''}); trying once more.`,
        error
      )
      this.timer = setTimeout(() => {
        if (!this.closing()) this.retry()
      }, SHEET_RETRY_MS)
      return
    }
    void classifyFailure(error, { loadFailed }).then(async (kind) => {
      const saved = kind === 'gone' && (await draftSaved()) === true
      console.error(
        `A sheet did not load (${failureName(kind, error)}${this.props.sheet ? `, ${this.props.sheet}` : ''}).`,
        error
      )
      if (this.live && this.state.error === error)
        this.setState({ kind, committed, saved })
    })
  }

  override componentDidUpdate(_: Props, before: State) {
    if (this.state.kind === 'offline' && before.kind !== 'offline')
      window.addEventListener('online', this.backOnline)
  }

  override componentWillUnmount() {
    this.live = false
    clearTimeout(this.timer)
    window.removeEventListener('online', this.backOnline)
  }

  private backOnline = () => {
    window.removeEventListener('online', this.backOnline)
    if (this.closing()) return
    // Focus on the notice (Try again) goes to the sheet's title, as a
    // press of Try again sends it, never to the page body.
    const node = this.node.current
    if (node?.contains(document.activeElement)) {
      const title = frameTitle(node)
      if (title) focusDestination(title)
    }
    this.retry()
  }

  private retry() {
    this.setState({ failed: false, error: null, kind: null })
    this.props.onRetry()
  }

  override render() {
    if (!this.state.failed) return this.props.children
    const { kind, error, committed, saved } = this.state
    // Sorting takes one request at most; the sheet stays busy meanwhile.
    if (!kind)
      return (
        <div
          ref={this.node}
          className="qt-sheet-loading"
          aria-busy="true"
          aria-label="Loading"
        />
      )
    const nothingSent = !this.props.afterSend
    const tryAgain = (
      <Button
        variant="secondary"
        onClick={(event) => {
          // This button goes with the notice: focus to the sheet's title
          // first, never to the page body.
          const title = frameTitle(event.currentTarget)
          if (title) focusDestination(title)
          this.retry()
        }}
      >
        Try again
      </Button>
    )
    let title: string
    let sentence: string | null
    let action = tryAgain
    switch (kind) {
      case 'offline':
        title = 'You’re offline'
        sentence = nothingSent ? 'Nothing was sent.' : null
        break
      case 'gone':
        title = 'Quilltip has been updated'
        sentence = saved
          ? 'Reload to continue. Your draft is saved.'
          : 'Reload to continue.'
        action = (
          <Button variant="primary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        )
        break
      case 'network':
        title = 'This did not load'
        sentence = nothingSent
          ? 'Check your connection. Nothing was sent.'
          : 'Check your connection.'
        break
      case 'threw':
        if (committed) {
          title = 'This part stopped working'
          sentence = null
        } else {
          title = 'This part did not open'
          sentence = nothingSent ? 'Nothing was sent.' : null
        }
        break
    }
    return (
      <div ref={this.node} data-error={failureName(kind, error)}>
        <Notice tone="failure" live title={title} action={action}>
          {sentence}
        </Notice>
      </div>
    )
  }
}
