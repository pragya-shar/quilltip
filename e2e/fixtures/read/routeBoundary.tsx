import { Component, type ReactNode } from 'react'
import { useQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import AppError from '../../../app/(app)/error'

/**
 * `?route=unguarded` (page.tsx): the page inside a stand-in for the
 * boundary Next puts around an `(app)` page, which draws the app's error
 * screen (app/(app)/error.tsx) with the error and a `reset` that draws the
 * page again, with a live read that has no boundary of its own, as the
 * writer page's own-page read for a signed-in reader (#663).
 */
export class RouteBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  reset = () => this.setState({ error: null })

  override render() {
    return this.state.error ? (
      <AppError error={this.state.error} reset={this.reset} />
    ) : (
      this.props.children
    )
  }
}

export function UnguardedRead() {
  useQuery(api.writerPage.isOwn, { userId: 'u1' as Id<'users'> })
  return null
}
