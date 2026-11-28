'use client'

import { Component, type ReactNode } from 'react'

/**
 * Catches a failed read of the account's copy (an address that is not a
 * draft id, an account error) and reports it as "the account has no such
 * draft", instead of taking the editor down.
 */
export class RowBoundary extends Component<
  { onError: () => void; children: ReactNode },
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
