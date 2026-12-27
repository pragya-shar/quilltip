'use client'

import { useContext, useLayoutEffect } from 'react'
import { PrivateView, VisiblePair } from '@/lib/auth/privateView'
import { sessions } from '@/lib/auth/tokenConfirmed'
import {
  type OptionalRestArgsOrSkip,
  useQuery_experimental,
} from 'convex/react'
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
  args: FunctionArgs<Query> | 'skip',
  options?: { callerIndependent?: boolean }
): QueryState<FunctionReturnType<Query>> {
  const pair = useContext(VisiblePair)
  const visibility = useContext(PrivateView)
  // Caller-independent reads never depend on auth and must not stall on token
  // confirmation or revert to pending when another tab stores a session. Once
  // the server rejects a stored token (`visibility === 'signed-out'`), reads
  // go out as signed out instead of staying blocked.
  const blocked =
    !options?.callerIndependent &&
    pair !== null &&
    pair !== undefined &&
    visibility === 'checking'
  const state = useQuery_experimental({
    query,
    args: blocked ? 'skip' : args,
    throwOnError: false,
  })
  const ended =
    !options?.callerIndependent &&
    state.status === 'error' &&
    sessions?.sessionEnd(state.error)
  useLayoutEffect(() => {
    if (pair && ended) sessions?.report(pair)
  }, [pair, ended])
  return blocked || (ended && pair) ? { status: 'pending' } : state
}

// Preserve the usual throwing read for ordinary errors. Session termination
// belongs to the provider, never to a page or a sheet error boundary.
export function useVisibleQuery<Q extends FunctionReference<'query'>>(
  query: Q,
  ...[args]: OptionalRestArgsOrSkip<Q>
): FunctionReturnType<Q> | undefined {
  const result = useQueryState(query, (args ?? {}) as FunctionArgs<Q> | 'skip')
  if (result.status === 'error') throw result.error
  return result.status === 'success' ? result.data : undefined
}

// Caller-independent public read: subscribes immediately and keeps its answer
// while a session token is being verified or rejected.
export function usePublicQuery<Q extends FunctionReference<'query'>>(
  query: Q,
  ...[args]: OptionalRestArgsOrSkip<Q>
): FunctionReturnType<Q> | undefined {
  const result = useQueryState(
    query,
    (args ?? {}) as FunctionArgs<Q> | 'skip',
    { callerIndependent: true }
  )
  if (result.status === 'error') throw result.error
  return result.status === 'success' ? result.data : undefined
}
