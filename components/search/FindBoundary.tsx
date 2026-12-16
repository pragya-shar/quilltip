'use client'

import { Component, type ReactNode } from 'react'

/**
 * Keeps a failed live search inside the page: the read throws while
 * `LiveFind` draws, and the page shows its unavailable state instead.
 * Remount it (a new key) to try again.
 */
export class FindBoundary extends Component<
  { children?: ReactNode; onError: () => void },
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
