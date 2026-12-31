'use client'

import { Component, type ReactNode } from 'react'
import { lazyPart } from '@/system/lazyPart'

/** Asks a failed read again (`retry`): its code comes with the first failure
 * and is never in the page's first load. */
const Again = lazyPart(() =>
  import('./LiveAgain').then((module) => module.LiveAgain)
).Part

type LiveBoundaryProps = {
  children?: ReactNode
  /** Called once each time what it holds throws while drawing. */
  onError: () => void
  /** A live read: after a throw it draws its child again on its own, so a
   * read the backend refused for a while (a pause, #663) is asked again and
   * answers once the backend does (`LiveAgain`). Without it, a throw is
   * final. */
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
 */
export class LiveBoundary extends Component<
  LiveBoundaryProps,
  { failed: boolean }
> {
  override state = { failed: false }
  /** Failures in a row since the last answer. */
  failures = 0

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch() {
    this.failures++
    this.props.onError()
  }

  override componentDidUpdate(before: LiveBoundaryProps) {
    if (this.props.answered && !before.answered) this.failures = 0
  }

  override render() {
    const { retry, children } = this.props
    if (!this.state.failed) return children
    return retry ? <Again of={this} /> : null
  }
}
