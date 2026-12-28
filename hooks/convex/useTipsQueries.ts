import { useVisibleQuery as useQuery } from '@/lib/convex/useQueryState'
import { api } from '@/convex/_generated/api'

export function useMyEarningsSummary() {
  return useQuery(api.tips.getMyEarningsSummary, {})
}
