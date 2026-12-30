'use client'

import { useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useConvex } from 'convex/react'
import { useAuthToken } from '@convex-dev/auth/react'
import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
} from 'convex/server'
import { convexToJson, type Value } from 'convex/values'
import { sessions, useTokenConfirmed } from '@/lib/auth/tokenConfirmed'
import { PrivateView } from '@/lib/auth/privateView'
import { tokenSubject } from '@/lib/auth/tokenSubject'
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

/** How long a read nobody reads keeps its answer, its count of failures and
 * its own subscription: the longest rest. A sheet that closes and opens
 * again in that time, or a step whose readers change places, is the same
 * read: it asks nothing more and shows what was answered. */
export const KEEP_MS = Math.max(...ASK_AGAIN_MS)

/** The query as the client follows it. */
type Watch = {
  onUpdate: (changed: () => void) => () => void
  localQueryResult: () => unknown
}

/**
 * One read, shared by every component that makes it. It follows the query
 * itself while anyone reads it, and an ask under way for KEEP_MS after the
 * last reader goes, so readers that come and go make no new ask: the client
 * asks once for all of them, and an answer that comes meanwhile counts. A subscription that failed stays failed until every
 * follower lets it go, so the read lets go while it rests, and its readers
 * read nothing meanwhile; then the read asks again.
 */
class SteadyRead {
  resting = false
  /** What the server last answered while anyone here was reading, and the
   * account whose session it answered (null: none). */
  answer: { value: unknown; account: string | null } | null = null
  /** The account of the session its readers last read under. */
  private account: string | null = null
  /** Whether the client has confirmed that session: until then its answers
   * are the earlier session's, and none is kept. */
  private confirmed = true
  /** The answer dropped for another account. The client goes on holding
   * it until the server answers the new session, so it is not taken as the
   * new account's. */
  private dropped: { value: unknown } | null = null
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private keeping: ReturnType<typeof setTimeout> | undefined
  private stop: (() => void) | null = null
  private listeners = new Set<() => void>()

  constructor(private watch: () => Watch | null) {}

  /** Every new ask was made, and the last one failed too. */
  get spent(): boolean {
    return !this.resting && this.failures >= ASK_AGAIN_MS.length
  }

  /** Spent for this account's readers: failures counted for another
   * account are not theirs. */
  spentFor(account: string | null): boolean {
    return this.spent && this.account === account
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    clearTimeout(this.keeping)
    this.keeping = undefined
    this.follow()
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size) return
      // A read whose every ask failed starts afresh with the next reader:
      // that is a Try again.
      if (this.spent) return this.reset()
      // Nobody reads it: it is kept for a while, then the next reader
      // starts afresh, with no earlier answer.
      const expire = () => {
        if (this.resting) this.keeping = setTimeout(expire, KEEP_MS)
        else this.reset()
      }
      this.keeping = setTimeout(expire, KEEP_MS)
      this.follow()
    }
  }

  answered(value: unknown) {
    if (!this.confirmed) return
    if (this.dropped && Object.is(this.dropped.value, value)) return
    this.dropped = null
    this.answer = { value, account: this.account }
    this.failures = 0
  }

  /** The session the readers read under names this account, confirmed by
   * the client or not yet. Nothing answered for another account may stand
   * for it, also an answer kept while nobody read it, and the other
   * account's failures are not its own: its read is asked again. */
  readUnder(account: string | null, confirmed: boolean) {
    this.confirmed = confirmed
    if (account !== this.account) {
      this.account = account
      if (this.failures) {
        this.failures = 0
        this.follow()
      }
    }
    if (!this.answer || this.answer.account === account) return
    this.dropped = { value: this.answer.value }
    this.answer = null
  }

  /** The read failed: rest, then ask again. */
  failed() {
    if (this.resting || this.spent) return
    const wait = ASK_AGAIN_MS[this.failures]!
    this.failures += 1
    this.rest(true)
    let polls = CLEARED_POLLS
    const wake = () => {
      if (this.cleared() || polls-- <= 0) this.rest(false)
      else this.timer = setTimeout(wake, CLEARED_POLL_MS)
    }
    this.timer = setTimeout(wake, wait)
  }

  /** Whether the client has let the failed answer go. */
  private cleared(): boolean {
    try {
      this.watch()?.localQueryResult()
      return true
    } catch {
      return false
    }
  }

  /** Follows the query while it is read, and not resting or spent; while
   * it is only kept, goes on following an ask under way but starts none.
   * Lets it go otherwise. */
  private follow() {
    const wanted =
      !this.resting &&
      !this.spent &&
      (this.listeners.size > 0 ||
        (this.keeping !== undefined && this.stop !== null))
    if (wanted && !this.stop) {
      const watch = this.watch()
      if (!watch) return
      this.stop = watch.onUpdate(() => {
        let value: unknown
        try {
          value = watch.localQueryResult()
        } catch (error) {
          if (this.account && sessions?.sessionEnd(error)) {
            this.answer = null
            this.dropped = null
            sessions?.report(this.account)
            return
          }
          return this.failed()
        }
        if (value !== undefined) this.answered(value)
      })
    } else if (!wanted && this.stop) {
      // After the client's own round of updates, which may be under way.
      queueMicrotask(this.stop)
      this.stop = null
    }
  }

  private reset() {
    clearTimeout(this.timer)
    clearTimeout(this.keeping)
    this.keeping = undefined
    this.resting = false
    this.answer = null
    this.dropped = null
    this.failures = 0
    this.follow()
  }

  private rest(resting: boolean) {
    this.resting = resting
    this.follow()
    for (const listener of [...this.listeners]) listener()
  }
}

const reads = new WeakMap<object, Map<string, SteadyRead>>()

/** The reads of a page with no client: a component drawn outside the
 * provider, as a test draws one. */
const noClient = {}

function readOf(
  client: Client | undefined,
  key: string,
  watch: () => Watch | null
) {
  let known = reads.get(client ?? noClient)
  if (!known) reads.set(client ?? noClient, (known = new Map()))
  let read = known.get(key)
  if (!read) known.set(key, (read = new SteadyRead(watch)))
  return read
}

const never = () => () => {}

/** The query's name, as `getFunctionName` gives it. That one comes with
 * `convex/server`'s whole entry, which a page's first load must not carry
 * (lib/convex/api.ts builds the references the same way). */
const nameOf = (query: FunctionReference<'query'>): string =>
  (query as unknown as Record<symbol, string>)[Symbol.for('functionName')]!

/** A steady read as it stands now. */
export type SteadyState<T> = {
  /** The last answer to this account; undefined: not known yet. */
  value: T | undefined
  /** Whether that is what the server answers now. False for an answer that
   * is kept while the read is asked again, or has failed for good. */
  fresh: boolean
  /** Every new ask has failed too. */
  error: Error | null
}

/**
 * `useQuery` for a screen that one failed answer must not take down, such
 * as a sheet someone is publishing from. The client does not ask again for
 * a query the server failed (a function that timed out on a busy server),
 * and `useQuery` throws that failure into the screen. Here:
 * - a failed read is asked again after each wait in ASK_AGAIN_MS;
 * - meanwhile it is what it last answered, or undefined (not known yet);
 * - a read that has answered before never throws: the last answer stands
 *   until the server sends another. With `lasting: 'throw'` it throws once
 *   every new ask has failed too: for a figure of money, which must not
 *   stand as current when the server cannot give it;
 * - a read that never answered and has failed every time throws, as
 *   `useQuery` does, and the screen's boundary offers Try again.
 * Nothing is kept once no component has read the query for KEEP_MS, and
 * an answer stands only for the account it was given to: the account of
 * the session token (none when signed out), once the client has confirmed
 * that session (lib/auth/tokenConfirmed.ts). Before that, as after a
 * sign-in on the page, the client's answers are the signed-out ones, and
 * none is kept. When the session names another account, or none, the
 * earlier answer is dropped, also one kept while nobody read it, and so
 * are the earlier account's failures: a read that then fails is not known
 * yet and is asked again, never the earlier account's.
 *
 * What the hook cannot tell by itself is which account an answer the
 * client sends was for: it holds because one client serves one account.
 * A page load takes its first account on its client; any other change of
 * account gives the page a new client before the auth library acts on it
 * (lib/auth/accountMove.ts, scripts/auth/account-gate.test.ts), and reads
 * are kept per client, so the new client's reads start with nothing.
 *
 * An account's own read that must answer null when signed out goes
 * through useSessionQuery (hooks/write).
 */
export function useSteadyQuery<Query extends FunctionReference<'query'>>(
  query: Query,
  args: FunctionArgs<Query> | 'skip',
  {
    lasting = 'keep',
    ...options
  }: { lasting?: 'keep' | 'throw'; callerIndependent?: boolean } = {}
): FunctionReturnType<Query> | undefined {
  const { value, error } = useSteadyState(query, args, options)
  if (error && (value === undefined || lasting === 'throw')) throw error
  return value
}

/** The same read, for a caller that must know whether its value is the
 * server's answer of now, or that must not be taken down by its failure: it
 * never throws. */
export function useSteadyState<Query extends FunctionReference<'query'>>(
  query: Query,
  args: FunctionArgs<Query> | 'skip',
  { callerIndependent = false }: { callerIndependent?: boolean } = {}
): SteadyState<FunctionReturnType<Query>> {
  const client = useConvex()
  const rawAccount = tokenSubject(useAuthToken())
  const tokenConfirmed = useTokenConfirmed()
  const visibility = useContext(PrivateView)
  const account =
    callerIndependent || visibility === 'signed-out' ? null : rawAccount
  const confirmed =
    callerIndependent || visibility === 'signed-out' ? true : tokenConfirmed
  const blocked =
    !callerIndependent &&
    account !== null &&
    (visibility === 'checking' || sessions?.has(account))
  const key =
    blocked || args === 'skip'
      ? null
      : `${nameOf(query)}|${JSON.stringify(convexToJson(args as Value))}`
  const read = useMemo(
    () =>
      key === null
        ? null
        : readOf(client, key, () =>
            // A stand-in client that cannot follow a query (a test's) leaves
            // the following to the readers.
            typeof client?.watchQuery === 'function'
              ? client.watchQuery(query, args as never)
              : null
          ),
    // `key` stands for the query and its arguments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, key]
  )
  const resting = useSyncExternalStore(
    read?.subscribe ?? never,
    () => read?.resting ?? false,
    () => false
  )
  const state = useQueryState(
    query,
    blocked || resting ? 'skip' : args,
    callerIndependent ? { callerIndependent: true } : undefined
  )

  useEffect(() => {
    if (!read) return
    read.readUnder(account, confirmed)
    if (resting || (!callerIndependent && sessions?.has(account))) return
    if (state.status === 'success') read.answered(state.data)
    else if (state.status === 'error') read.failed()
  })

  if (!read || (!callerIndependent && sessions?.has(account)))
    return { value: undefined, fresh: false, error: null }
  if (state.status === 'success')
    return { value: state.data, fresh: true, error: null }
  const kept = read.answer?.account === account ? read.answer.value : undefined
  return {
    value: kept as FunctionReturnType<Query> | undefined,
    fresh: false,
    error:
      state.status === 'error' && read.spentFor(account) ? state.error : null,
  }
}
