'use client'

import { Component, type ReactNode } from 'react'
import { HistoryNotice } from '@/components/account/HistoryNotice'
import { TIP_HISTORY } from '@/lib/copy/tip-history'

/**
 * A tip history read that failed (`useQuery` throws its error). "Try again"
 * mounts the reads anew: Convex drops a query when its last subscriber goes
 * and asks the server again when one comes back.
 */
export class HistoryBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    if (this.state.failed)
      return (
        <HistoryNotice
          message={TIP_HISTORY.failed}
          onRetry={() => this.setState({ failed: false })}
        />
      )
    return this.props.children
  }
}
