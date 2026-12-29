/** convex/react for the You fixture, over the stand-in backend. */
import { useCallback, useSyncExternalStore } from 'react'
import { getFunctionName } from 'convex/server'
import * as backend from './backend'

type Ref = Parameters<typeof getFunctionName>[0]

const useVersion = () =>
  useSyncExternalStore(backend.subscribe, backend.getVersion, () => 0)

// Answers are stable between backend changes, as a subscription's are.
const cache = new Map<string, unknown>()
let cachedAt = -1

export function useConvexAuth() {
  useVersion()
  return { isLoading: false, isAuthenticated: !!backend.current().user }
}

export function useQuery(ref: Ref, args?: Record<string, unknown> | 'skip') {
  const version = useVersion()
  if (args === 'skip') return undefined
  if (cachedAt !== version) {
    cache.clear()
    cachedAt = version
  }
  const key = `${getFunctionName(ref)}:${JSON.stringify(args ?? {})}`
  if (!cache.has(key))
    cache.set(key, backend.query(getFunctionName(ref), args ?? {}))
  return cache.get(key)
}

/** The balance's thanks for tips read this way: none is answered here. */
const NO_ANSWERS: Record<string, undefined> = {}
export const useQueries = () => NO_ANSWERS

/** The balance's tipped words, a list read in pages: none is answered here. */
const NO_PAGE = {
  results: [],
  status: 'LoadingFirstPage' as const,
  isLoading: true,
  loadMore: () => {},
}
export const usePaginatedQuery = () => NO_PAGE

export function useMutation(ref: Ref) {
  const name = getFunctionName(ref)
  return useCallback(
    (args: Record<string, unknown>) => backend.mutate(name, args),
    [name]
  )
}

// One client for the page, as the provider gives it: a read the backend
// answered is never held failed here, and its answers come through
// `useQuery`, so following a query adds nothing.
const client = {
  watchQuery: () => ({
    onUpdate: () => () => {},
    localQueryResult: () => undefined,
  }),
}
export const useConvex = () => client

// The sign-in form reads the passkey switch with the non-throwing read; the
// You fixture never answers it (the form counts that as closed). Any other
// read answers as `useQuery` does.
export function useQuery_experimental({
  query,
  args,
}: {
  query: Ref
  args: Record<string, unknown> | 'skip'
  throwOnError?: boolean
}) {
  const data = useQuery(query, args)
  if (getFunctionName(query) === 'passkeys:registrationIsOpen')
    return { status: 'pending' as const }
  return data === undefined
    ? { status: 'pending' as const }
    : { status: 'success' as const, data }
}

// The shell's sheets include the confirm sheet, which calls an action; the
// You fixture has no action to answer, so it answers nothing.
export function useAction(ref: Ref) {
  const name = getFunctionName(ref)
  return useCallback(
    async (_args: Record<string, unknown>) => {
      throw new Error(`The You fixture has no action ${name}`)
    },
    [name]
  )
}
