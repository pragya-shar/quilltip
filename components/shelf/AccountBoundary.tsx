'use client'

import { Component, type ReactNode } from 'react'

/**
 * Catches a failure while the account's rows load (a query that throws), so
 * the Shelf can say so and keep what this browser has. `onError` reports
 * it; the Shelf then draws the browser's rows without this subtree.
 */
export class AccountBoundary extends Component<
  { children: ReactNode; onError: () => void },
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
