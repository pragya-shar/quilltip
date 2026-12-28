'use client'
import { createContext, useContext } from 'react'
import { useConvexAuth } from 'convex/react'

export type Visibility = 'current' | 'checking' | 'signed-out'
export const VisiblePair = createContext<string | null | undefined>(undefined)
export const PrivateView = createContext<Visibility>('current')

export function useVisibleAuth() {
  const auth = useConvexAuth()
  const visibility = useContext(PrivateView)
  return visibility === 'current'
    ? auth
    : { ...auth, isLoading: visibility === 'checking', isAuthenticated: false }
}
