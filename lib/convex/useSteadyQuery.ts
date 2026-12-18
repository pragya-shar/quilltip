'use client'

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useConvex } from 'convex/react'
import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
} from 'convex/server'
import { convexToJson, type Value } from 'convex/values'
import { useQueryState } from './useQueryState'

/** How long a read that failed rests before each new ask. After the last,
 * a failure is the caller's. */
export const ASK_AGAIN_MS = [1_000, 3_000]
/** A failed answer stays with the client until the server confirms nobody
 * reads it: how often that is looked for, and how many times, before the
 * read is asked again anyway. */
const CLEARED_POLL_MS = 250
const CLEARED_POLLS = 40

type Client = ReturnType<typeof useConvex>

/**
 * One read, shared by every component that makes it. The client gives all
 * of them one subscription, and a subscription that failed stays failed
 * until each of them has let it go, so they rest and ask again together.
 */
class SteadyRead {
  resting = false
  /** What the account last answered while anyone here was reading. */
  answer: { value: unknown } | null = null
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<() => void>()

  /** Every new ask was made, and the last one failed too. */
  get spent(): boolean {
    return !this.resting && this.failures >= ASK_AGAIN_MS.length
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size) return
      // Nobody reads it: the next reader starts afresh, with no earlier
      // answer. Readers that change places in one commit (a sheet's next
      // step) all let go before the new ones join: they are the same read,
      // so wait for the commit's effects to end before starting afresh.
      queueMicrotask(() => {
        if (this.listeners.size) return
        clearTimeout(this.timer)
        this.resting = false
        this.answer = null
        this.failures = 0
      })
    }
  }

  answered(value: unknown) {
    this.answer = { value }
    this.failures = 0
  }

  /** The read failed: rest, then ask again. `cleared` says whether the
   * client has let the failed answer go. */
  failed(cleared: () => boolean) {
    if (this.resting || this.spent) return
    const wait = ASK_AGAIN_MS[this.failures]!
    this.failures += 1
    this.rest(true)
    let polls = CLEARED_POLLS
    const wake = () => {
      if (cleared() || polls-- <= 0) this.rest(false)
      else this.timer = setTimeout(wake, CLEARED_POLL_MS)
    }
    this.timer = setTimeout(wake, wait)
  }

  private rest(resting: boolean) {
    this.resting = resting
    for (const listener of [...this.listeners]) listener()
  }
}

const reads = new WeakMap<object, Map<string, SteadyRead>>()

function readOf(client: Client, key: string): SteadyRead {
  let known = reads.get(client)
  if (!known) reads.set(client, (known = new Map()))
  let read = known.get(key)
  if (!read) known.set(key, (read = new SteadyRead()))
  return read
}

const never = () => () => {}

/** The query's name, as `getFunctionName` gives it. That one comes with
 * `convex/server`'s whole entry, which a page's first load must not carry
 * (lib/convex/api.ts builds the references the same way). */
const nameOf = (query: FunctionReference<'query'>): string =>
  (query as unknown as Record<symbol, string>)[Symbol.for('functionName')]!

/**
 * `useQuery` for a screen that one failed answer must not take down, such
 * as a sheet someone is publishing from. The client does not ask again for
 * a query the server failed (a function that timed out on a busy server),
 * and `useQuery` throws that failure into the screen. Here:
 * - a failed read is asked again after each wait in ASK_AGAIN_MS;
 * - meanwhile it is what it last answered, or undefined (not known yet);
 * - a read that has answered before never throws: the last answer stands
 *   until the server sends another;
 * - a read that never answered and has failed every time throws, as
 *   `useQuery` does, and the screen's boundary offers Try again.
 * Nothing is kept once no component reads the query. An account's own read
 * goes through useSessionQuery (hooks/write), which stops reading, and so
 * keeps nothing, when the session ends.
 */
export function useSteadyQuery<Query extends FunctionReference<'query'>>(
  query: Query,
  args: FunctionArgs<Query> | 'skip'
): FunctionReturnType<Query> | undefined {
  const client = useConvex()
  const key =
    args === 'skip'
      ? null
      : `${nameOf(query)}|${JSON.stringify(convexToJson(args as Value))}`
  const read = useMemo(
    () => (key === null ? null : readOf(client, key)),
    [client, key]
  )
  const resting = useSyncExternalStore(
    read?.subscribe ?? never,
    () => read?.resting ?? false,
    () => false
  )
  const state = useQueryState(query, resting ? 'skip' : args)

  const cleared = useCallback(() => {
    try {
      client.watchQuery(query, args as never).localQueryResult()
      return true
    } catch {
      return false
    }
    // `key` stands for the query and its arguments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, key])
  useEffect(() => {
    if (!read || resting) return
    if (state.status === 'success') read.answered(state.data)
    else if (state.status === 'error') read.failed(cleared)
  })

  if (!read) return undefined
  if (state.status === 'success') return state.data
  if (read.answer) return read.answer.value as FunctionReturnType<Query>
  if (state.status === 'error' && read.spent) throw state.error
  return undefined
}
