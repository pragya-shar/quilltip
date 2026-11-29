'use client'

import { Component, type ReactNode } from 'react'

type LiveBoundaryProps = {
  children?: ReactNode
  /** Called once when the lazily loaded tip code throws while drawing. */
  onError: () => void
}

/**
 * Keeps a failure of the money layer's lazy code inside the tip bar: a throw
 * while `LiveTip` draws reads as a failed load (the bar says so, with Try
 * again), and the article stays on the page. `LiveTip` draws nothing, so
 * the boundary adds no element around it.
 */
export class LiveBoundary extends Component<
  LiveBoundaryProps,
  { failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch() {
    this.props.onError()
  }

  override render() {
    return this.state.failed ? null : this.props.children
  }
}
