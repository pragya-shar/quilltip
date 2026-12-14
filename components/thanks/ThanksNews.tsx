'use client'

import { useAccount } from '@/lib/auth/account'
import { ThanksNewsRegion, type ThanksNewsProps } from './ThanksNewsRegion'

/**
 * Says a thanks that arrives while the tips are on screen: "Tomás thanked
 * you." One quiet region per surface, there and empty from the first frame.
 * What a tip already had when it came on screen is never said: the first
 * time a tip is seen here only counts it. Another account starts afresh.
 */
export function ThanksNews(props: ThanksNewsProps) {
  const account = useAccount()
  return <ThanksNewsRegion key={account ?? ''} {...props} />
}
