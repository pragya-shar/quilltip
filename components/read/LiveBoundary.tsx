'use client'

import { Component, type ReactNode } from 'react'

/** A live read's first rest after a failure; each later rest is twice the
 * one before, up to RETRY_MAX_MS. */
export const RETRY_MS = 5_000
export const RETRY_MAX_MS = 60_000

type LiveBoundaryProps = {
  children?: ReactNode
  /** Called once each time what it holds throws while drawing. */
  onError: () => void
  /** A live read: after a throw it draws its child again on its own, so a
   * read the backend refused for a while (a pause, #663) is asked again and
   * answers once the backend does. Without it, a throw is final. */
  retry?: boolean
}

/**
 * Keeps a failure inside the part of the page it is about. A throw while
 * the money layer's lazy `LiveTip` draws reads as a failed load (the bar
 * says so, with Try again), and the article stays on the page. A live read
 * that throws reports it (the caller decides what is unknown meanwhile) and,
 * with `retry`, is drawn again after a rest. What it holds draws nothing,
 * so the boundary adds no element around it.
 */
export class LiveBoundary extends Component<
  LiveBoundaryProps,
  { failed: boolean }
> {
  override state = { failed: false }
  /** The last rest after a failure, in ms. */
  declare private rest?: number

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch() {
    this.props.onError()
    // While failed nothing is drawn, so nothing throws again until the rest
    // is over. A rest that ends after the boundary left the page changes
    // nothing: React ignores a state change on an unmounted component.
    if (this.props.retry)
      setTimeout(
        () => this.setState({ failed: false }),
        (this.rest = Math.min((this.rest ?? RETRY_MS / 2) * 2, RETRY_MAX_MS))
      )
  }

  override render() {
    return this.state.failed ? null : this.props.children
  }
}
