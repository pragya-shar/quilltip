/**
 * Turning tips on for a published article: the article is registered so
 * tips reach the writer's confirmed receiving address, signed in the
 * writer's own wallet, only after their press. The registrar itself
 * (`components/write/sheets/tips/registerTips.ts`, with the wallet and the
 * Stellar client) loads on that press; these are the words and the state
 * the Publish sheet shows around it.
 */
import type { ConvexReactClient } from 'convex/react'

export type RegistrarPhase =
  | 'preparing'
  | 'connecting'
  | 'simulating'
  | 'signing'
  | 'sending'
  | 'recording'

export type RegistrarResult =
  | { status: 'submitted' }
  | { status: 'cancelled' }
  | { status: 'failed'; title: string; detail: string }

export type TipsRegistrar = (input: {
  articleId: string
  convex: ConvexReactClient
  onPhase: (phase: RegistrarPhase) => void
}) => Promise<RegistrarResult>

/** What the writer is asked, in plain words, at each step. */
export const PHASE_WORDS: Record<RegistrarPhase, string> = {
  preparing: 'Getting the request ready…',
  connecting: 'Choose the wallet that holds your receiving address.',
  simulating: 'Checking the request…',
  signing:
    'Approve the request in your wallet. It turns on tips for this article and sends them to your address.',
  sending: 'Sending the request…',
  recording: 'Almost done…',
}

export type TipsState =
  | { kind: 'loading' }
  /** This deployment cannot turn tips on at all. */
  | { kind: 'not-here' }
  | { kind: 'off' }
  /** Sent; waiting until it is confirmed. */
  | { kind: 'confirming' }
  /** Held for a check by Quilltip before it can complete. */
  | { kind: 'review' }
  | { kind: 'on' }

type Registration = {
  v2Enabled: boolean
  registration: { status: string } | null
  submission: {
    status: string
    needsReview: boolean
  } | null
} | null

/** The tips state of a published article, from the account's record. */
export function tipsState(registration: Registration | undefined): TipsState {
  if (registration === undefined) return { kind: 'loading' }
  if (registration === null) return { kind: 'off' }
  if (registration.registration?.status === 'REGISTERED') return { kind: 'on' }
  if (!registration.v2Enabled) return { kind: 'not-here' }
  const submission = registration.submission
  if (submission?.needsReview) return { kind: 'review' }
  if (submission && ['PREPARED', 'SUBMITTED'].includes(submission.status))
    return { kind: 'confirming' }
  return { kind: 'off' }
}
