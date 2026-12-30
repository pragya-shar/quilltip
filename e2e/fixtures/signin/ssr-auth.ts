// The two auth imports as the server renders /signin: nothing is known yet.
export const useConvexAuth = () => ({ isLoading: true, isAuthenticated: false })
export const useAuthToken = (): string | null => null
export const useAuthActions = () => ({
  signIn: async () => ({ signingIn: false }),
  signOut: async () => {},
})

// The client that every page has, on the server too
// (components/providers/Providers.tsx). There it holds no account.
const client = { url: 'https://fixture.invalid' }
export const useConvex = () => client
// What the shell's balance asks for on the server: no answers.
export const useQuery = () => undefined
export const useQuery_experimental = () => ({ status: 'pending' as const })
export const usePaginatedQuery = () => ({
  results: [],
  status: 'Exhausted',
  isLoading: false,
  loadMore() {},
})
export const useQueries = () => ({})
export const useMutation = () => async () => undefined
export const useAction = () => async () => undefined
