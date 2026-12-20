'use client'

import { Component, type ReactNode } from 'react'

/** A live read's first rest after a failure; each later rest is twice the
 * one before, up to RETRY_MAX_MS. */
export const RETRY_MS = 5_000
export const RETRY_MAX_MS = 60_000
/** How many times in a row a failed read is asked again on the clock alone.
 * After them, each ask also waits for a sign of the reader. */
export const RETRY_UNSEEN = 12

/** A reader is at the page: it came into view, took focus, moved, or took a
 * press. */
const SIGNS = [
  'visibilitychange',
  'focus',
  'scroll',
  'pointerdown',
  'keydown',
] as const
const QUIET = { capture: true, passive: true }

type LiveBoundaryProps = {
  children?: ReactNode
  /** Called once each time what it holds throws while drawing. */
  onError: () => void
  /** A live read: after a throw it draws its child again on its own, so a
   * read the backend refused for a while (a pause, #663) is asked again and
   * answers once the backend does. Without it, a throw is final. */
  retry?: boolean
  /** With `retry`: the read has its answer. From then a new failure starts
   * at the first rest again. */
  answered?: boolean
}

/**
 * Keeps a failure inside the part of the page it is about. A throw while
 * the money layer's lazy `LiveTip` draws reads as a failed load (the bar
 * says so, with Try again), and the article stays on the page. A live read
 * that throws reports it (the caller decides what is unknown meanwhile) and,
 * with `retry`, is drawn again after a rest. What it holds draws nothing,
 * so the boundary adds no element around it.
 *
 * It cannot tell why a read failed (the pause rule is server only), so every
 * failure is asked again, and what bounds the asking is the reader: a page
 * nobody looks at asks nothing, and a read that keeps failing is asked again
 * only while someone is reading.
 */
export class LiveBoundary extends Component<
  LiveBoundaryProps,
  { failed: boolean }
> {
  override state = { failed: false }
  /** The last rest after a failure, in ms. */
  declare private rest?: number
  /** Failures in a row since the last answer. */
  declare private failures?: number
  declare private timer?: ReturnType<typeof setTimeout>
  /** The rest is over, and the ask waits for a sign of the reader. */
  declare private waiting?: boolean
  /** It left the page while failed, with an ask still owed. */
  declare private left?: boolean

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch() {
    this.props.onError()
    if (!this.props.retry) return
    this.failures = (this.failures ?? 0) + 1
    this.rest = Math.min((this.rest ?? RETRY_MS / 2) * 2, RETRY_MAX_MS)
    // While failed nothing is drawn, so nothing throws again until the rest
    // is over.
    this.timer = setTimeout(this.rested, this.rest)
  }

  override componentDidMount() {
    // Shown again after React hid it while failed: its rest ended with the
    // hiding, so the ask is due now.
    if (this.left) this.rested()
    this.left = false
  }

  override componentDidUpdate(before: LiveBoundaryProps) {
    if (this.props.answered && !before.answered)
      this.rest = this.failures = undefined
  }

  override componentWillUnmount() {
    this.left = this.state.failed && this.props.retry
    clearTimeout(this.timer)
    this.wait(false)
  }

  private rested = () => {
    if (document.hidden || (this.failures ?? 0) > RETRY_UNSEEN) this.wait(true)
    else this.again()
  }

  private seen = () => {
    if (!document.hidden) this.again()
  }

  private again() {
    this.wait(false)
    this.setState({ failed: false })
  }

  private wait(on: boolean) {
    if (!!this.waiting === on) return
    this.waiting = on
    for (const sign of SIGNS)
      if (on) window.addEventListener(sign, this.seen, QUIET)
      else window.removeEventListener(sign, this.seen, QUIET)
  }

  override render() {
    return this.state.failed ? null : this.props.children
  }
}
