import { useVisibleQuery } from '@/lib/convex/useQueryState'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/types/convex'

// Both lists depend on who asks: a person sees their own, everyone else only
// a published writer's. So they wait for the sign-in to be checked.

export type NFTsByOwnerPaginatedArgs = {
  ownerId: Id<'users'>
  page?: number
  limit?: number
}

export function useNFTsByOwnerPaginated(
  args: NFTsByOwnerPaginatedArgs | 'skip'
) {
  return useVisibleQuery(
    api.nfts.getNFTsByOwnerPaginated,
    args === 'skip' ? 'skip' : args
  )
}

export type UserMintedNFTsPaginatedArgs = {
  userId: Id<'users'>
  page?: number
  limit?: number
}

export function useUserMintedNFTsPaginated(
  args: UserMintedNFTsPaginatedArgs | 'skip'
) {
  return useVisibleQuery(
    api.nfts.getUserMintedNFTsPaginated,
    args === 'skip' ? 'skip' : args
  )
}
