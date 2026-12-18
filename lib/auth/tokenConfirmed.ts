'use client'

import { createContext, useContext } from 'react'

/**
 * Whether the page's Convex client is signed in as its session token says:
 * no token, or one the backend confirmed on this client. False from a
 * sign-in on the page until the backend confirms it, and while a page
 * load's stored token waits for its first answer: meanwhile the client's
 * answers are the signed-out ones. Given by AuthSessionProvider
 * (components/providers/AuthSessionProvider.tsx); true outside it.
 */
export const TokenConfirmed = createContext(true)

export const useTokenConfirmed = () => useContext(TokenConfirmed)
