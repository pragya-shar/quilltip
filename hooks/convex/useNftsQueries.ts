import { useVisibleQuery as useQuery } from '@/lib/convex/useQueryState'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/types/convex'

export type NFTsByOwnerPaginatedArgs = {
  ownerId: Id<'users'>
  page?: number
  limit?: number
}

export function useNFTsByOwnerPaginated(
  args: NFTsByOwnerPaginatedArgs | 'skip'
) {
  return useQuery(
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
  return useQuery(
    api.nfts.getUserMintedNFTsPaginated,
    args === 'skip' ? 'skip' : args
  )
}
