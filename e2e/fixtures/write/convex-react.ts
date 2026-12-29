// convex/react for the write suite: every call goes to the fixture server
// (e2e/fixtures/write/backend.mjs), which plays the account. Queries are
// live: they are read again every 600 ms and after each mutation, so the
// editor sees a change made on another "device" (another browser context
// on the same run). The run and the signed-in user come from cookies the
// spec sets (`qt_run`, `qt_user`); the fixture's sign-in sheet sets
// `qt_user` and tells the page.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ConvexError } from 'convex/values'
import { getFunctionName, type FunctionReference } from 'convex/server'

function cookie(name: string): string | null {
  const found = document.cookie
    .split('; ')
    .find((part) => part.startsWith(`${name}=`))
  return found ? decodeURIComponent(found.slice(name.length + 1)) : null
}

// ---- Who is signed in ----------------------------------------------------

const authListeners = new Set<() => void>()
export function fixtureUser(): string | null {
  return cookie('qt_user')
}
export function signInAs(user: string | null) {
  document.cookie = user
    ? `qt_user=${user}; path=/`
    : 'qt_user=; path=/; max-age=0'
  authListeners.forEach((listener) => listener())
  refetchAll()
}
;(window as unknown as { __fixtureSignIn: typeof signInAs }).__fixtureSignIn =
  signInAs

export function useConvexAuth() {
  const user = useSyncExternalStore((listener) => {
    authListeners.add(listener)
    return () => authListeners.delete(listener)
  }, fixtureUser)
  return { isLoading: false, isAuthenticated: !!user }
}

// ---- Calls -----------------------------------------------------------------

async function call(kind: string, name: string, args: unknown) {
  const response = await fetch('/api/call', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, name, args }),
  })
  const body = (await response.json()) as {
    value?: unknown
    error?: string
    data?: unknown
  }
  if (response.ok) return body.value
  if (response.status === 400 && body.data)
    throw new ConvexError(body.data as string)
  throw new Error(body.error ?? 'Fixture call failed')
}

// ---- Live queries ----------------------------------------------------------

type Entry = {
  name: string
  args: unknown
  value: unknown
  error: unknown
  loaded: boolean
  listeners: Set<() => void>
  version: number
  /** The last read started: an earlier one answering later is dropped. */
  reads: number
  /** A read has not answered yet. */
  reading: boolean
}
const cache = new Map<string, Entry>()

// As the real client: once a mutation has answered, every query this page
// follows reflects it, and no answer is older than one already shown. A
// read started before the latest mutation answered is dropped (the read
// that mutation starts brings the newer answer), as is a read overtaken by
// a newer read of the same query.
let mutationsDone = 0

async function load(entry: Entry) {
  const read = ++entry.reads
  const after = mutationsDone
  const current = () => read === entry.reads && after === mutationsDone
  entry.reading = true
  try {
    const value = await call('query', entry.name, entry.args)
    if (!current()) return
    const changed =
      !entry.loaded ||
      entry.error ||
      JSON.stringify(value) !== JSON.stringify(entry.value)
    entry.value = value
    entry.error = null
    entry.loaded = true
    if (changed) {
      entry.version++
      entry.listeners.forEach((listener) => listener())
    }
  } catch (error) {
    // Offline: keep the last answer, as the real client does.
    if (error instanceof TypeError || !current()) return
    entry.error = error
    entry.loaded = true
    entry.version++
    entry.listeners.forEach((listener) => listener())
  } finally {
    if (read === entry.reads) entry.reading = false
  }
}

/**
 * Reads every followed query again. `fresh`: after a mutation or a change
 * of user, even where a read is still out (that read is dropped). The
 * regular poll leaves a query whose read is still out alone.
 */
function refetchAll(fresh = true) {
  for (const entry of cache.values())
    if (entry.listeners.size && (fresh || !entry.reading)) void load(entry)
}
setInterval(() => refetchAll(false), 600)

function entryFor(name: string, args: unknown): Entry {
  const key = `${name}:${JSON.stringify(args)}`
  let entry = cache.get(key)
  if (!entry) {
    entry = {
      name,
      args,
      value: undefined,
      error: null,
      loaded: false,
      listeners: new Set(),
      version: 0,
      reads: 0,
      reading: false,
    }
    cache.set(key, entry)
  }
  return entry
}

const NONE = { listeners: new Set<() => void>(), version: 0 }

/** The query's entry as the page reads it; never throws. */
function useEntry(ref: FunctionReference<'query'>, args?: unknown) {
  const skip = args === 'skip'
  const entry = skip ? null : entryFor(getFunctionName(ref), args ?? {})
  // A failed query nobody is watching is asked again when watched again,
  // as the real client subscribes afresh.
  if (entry?.error && entry.listeners.size === 0) {
    entry.error = null
    entry.loaded = false
  }
  useSyncExternalStore(
    (listener) => {
      const target = entry ?? NONE
      target.listeners.add(listener)
      return () => target.listeners.delete(listener)
    },
    () => (entry ?? NONE).version
  )
  useEffect(() => {
    if (entry && !entry.loaded) void load(entry)
  }, [entry])
  return entry
}

export function useQuery(ref: FunctionReference<'query'>, args?: unknown) {
  const entry = useEntry(ref, args)
  if (!entry || !entry.loaded) return undefined
  if (entry.error) throw entry.error
  return entry.value
}

/** As the real hook (lib/convex/useQueryState): the state, never a throw. */
export function useQuery_experimental({
  query,
  args,
}: {
  query: FunctionReference<'query'>
  args: unknown
  throwOnError?: boolean
}):
  | { status: 'pending' }
  | { status: 'success'; data: unknown }
  | { status: 'error'; error: Error } {
  const entry = useEntry(query, args)
  if (!entry || !entry.loaded) return { status: 'pending' }
  if (entry.error) return { status: 'error', error: entry.error as Error }
  return { status: 'success', data: entry.value }
}

type Page<Row> = { page: Row[]; isDone: boolean; continueCursor: string }

/**
 * As the real hook, for the desk's paged reads: `results`, `status` and
 * `loadMore`. It asks for every row loaded so far in one read (a cursor of
 * null and a growing `numItems`), which the fixture's account answers in
 * order; the rows loaded stay shown while more load.
 */
export function usePaginatedQuery<Row>(
  ref: FunctionReference<'query'>,
  args: Record<string, unknown> | 'skip',
  options: { initialNumItems: number }
) {
  const [numItems, setNumItems] = useState(options.initialNumItems)
  const value = useQuery(
    ref,
    args === 'skip'
      ? 'skip'
      : { ...args, paginationOpts: { numItems, cursor: null } }
  ) as Page<Row> | undefined
  const last = useRef<Page<Row> | undefined>(undefined)
  if (value) last.current = value
  const shown = value ?? (args === 'skip' ? undefined : last.current)
  const status =
    args === 'skip' || !shown
      ? 'LoadingFirstPage'
      : !value
        ? 'LoadingMore'
        : value.isDone
          ? 'Exhausted'
          : 'CanLoadMore'
  return {
    results: shown?.page ?? [],
    status,
    isLoading: status === 'LoadingFirstPage' || status === 'LoadingMore',
    loadMore: (more: number) => {
      if (status === 'CanLoadMore') setNumItems((n) => n + more)
    },
  } as const
}

/** The balance's thanks for tips read this way: none is answered here. */
const NO_ANSWERS: Record<string, undefined> = {}
export const useQueries = () => NO_ANSWERS

export function useMutation(ref: FunctionReference<'mutation'>) {
  const name = getFunctionName(ref)
  return async (args: unknown) => {
    try {
      return await call('mutation', name, args)
    } finally {
      mutationsDone++
      refetchAll()
    }
  }
}

const client = {
  get bound() {
    return fixtureUser()
  },
  connectionState: () => ({ isWebSocketConnected: navigator.onLine }),
  subscribeToConnectionState: (changed: () => void) => {
    window.addEventListener('offline', changed)
    window.addEventListener('online', changed)
    return () => {
      window.removeEventListener('offline', changed)
      window.removeEventListener('online', changed)
    }
  },
  // As the real client: a query this page already follows answers with the
  // value it holds (which may be a moment behind the account), not a fresh
  // read.
  query: (ref: FunctionReference<'query'>, args: unknown) => {
    const name = getFunctionName(ref)
    const followed = cache.get(`${name}:${JSON.stringify(args ?? {})}`)
    if (followed?.listeners.size && followed.loaded && !followed.error)
      return Promise.resolve(followed.value)
    return call('query', name, args ?? {})
  },
  mutation: async (ref: FunctionReference<'mutation'>, args: unknown) => {
    try {
      return await call('mutation', getFunctionName(ref), args ?? {})
    } finally {
      mutationsDone++
      refetchAll()
    }
  },
  action: (ref: FunctionReference<'action'>, args: unknown) =>
    call('action', getFunctionName(ref), args ?? {}),
  // As the real client: what the page holds of a query, a failure thrown,
  // while anyone follows it (lib/convex/useSteadyQuery.ts asks again only
  // once a failure is let go).
  watchQuery: (ref: FunctionReference<'query'>, args: unknown) => ({
    // Following, as the page's own reads do: a failed query nobody follows
    // is asked afresh.
    onUpdate: (changed: () => void) => {
      const entry = entryFor(getFunctionName(ref), args ?? {})
      if (entry.error && entry.listeners.size === 0) {
        entry.error = null
        entry.loaded = false
      }
      entry.listeners.add(changed)
      if (!entry.loaded && !entry.reading) void load(entry)
      return () => void entry.listeners.delete(changed)
    },
    localQueryResult: () => {
      const held = cache.get(
        `${getFunctionName(ref)}:${JSON.stringify(args ?? {})}`
      )
      if (!held?.listeners.size || !held.loaded) return undefined
      if (held.error) throw held.error
      return held.value
    },
  }),
}

export function useConvex() {
  return client
}
