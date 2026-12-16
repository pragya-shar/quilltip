'use client'

import { useQuery_experimental } from 'convex/react'
import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
} from 'convex/server'

export type QueryState<T> =
  | { status: 'pending' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: Error }

/**
 * A query read that never throws: an error (a backend without the function,
 * a function that threw) comes back as `status: 'error'`, never as an error
 * during render that a boundary far up would catch. `'skip'` reads nothing.
 *
 * The one place app code uses convex's `useQuery_experimental`, so a change
 * to it under the version range shows in this helper's test
 * (scripts/signin/query-state.test.tsx).
 */
export function useQueryState<Query extends FunctionReference<'query'>>(
  query: Query,
  args: FunctionArgs<Query> | 'skip'
): QueryState<FunctionReturnType<Query>> {
  return useQuery_experimental({ query, args, throwOnError: false })
}
