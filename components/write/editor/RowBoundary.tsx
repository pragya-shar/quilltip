'use client'

import { Component, type ReactNode } from 'react'

/**
 * Catches a failed read of the account's copy and hands the error on,
 * instead of taking the editor down. The editor decides what it means: an
 * address that is not a draft id is "not here"; any other failure is only
 * a failed read.
 */
export class RowBoundary extends Component<
  { onError: (error: unknown) => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override componentDidCatch(error: unknown) {
    this.props.onError(error)
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}
