/**
 * Every tip kind and status, as the #712 test (scripts/tips/tip-counting.test.ts)
 * lists them, for the browse ranking tests (#818).
 */
/** One tip row as each kind and status stores it. */
export type Kind = {
  name: string
  cents: number
  status: string
  contractVersion?: 'v1' | 'v2'
  channel?: 'direct' | 'batch' | 'tab'
  verified?: boolean
  needsReview?: boolean
  reviewResolution?: 'credit_decoded' | 'no_credit'
  earningsApplied?: boolean
}

/** Every kind and status, with a distinct amount so a total names its rows. */
export const KINDS: Kind[] = [
  { name: 'v1 confirmed', cents: 1, status: 'CONFIRMED', verified: true },
  { name: 'v1 confirmed, never verified', cents: 2, status: 'CONFIRMED' },
  { name: 'v1 pending', cents: 4, status: 'PENDING' },
  { name: 'v1 failed', cents: 8, status: 'FAILED' },
  { name: 'v1 unverified legacy', cents: 16, status: 'UNVERIFIED' },
  {
    name: 'v2 confirmed',
    cents: 32,
    status: 'CONFIRMED',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
  },
  {
    name: 'v2 batch confirmed',
    cents: 64,
    status: 'CONFIRMED',
    contractVersion: 'v2',
    channel: 'batch',
    verified: true,
  },
  {
    name: 'v2 mismatch, paid',
    cents: 128,
    status: 'MISMATCH',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
  },
  {
    name: 'v2 mismatch, needs review',
    cents: 256,
    status: 'MISMATCH',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
    needsReview: true,
  },
  {
    name: 'v2 mismatch, resolved credit_decoded',
    cents: 512,
    status: 'MISMATCH',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
    reviewResolution: 'credit_decoded',
  },
  {
    name: 'v2 mismatch, resolved no_credit',
    cents: 1024,
    status: 'MISMATCH',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
    reviewResolution: 'no_credit',
  },
  ...(['PREPARED', 'SUBMITTED', 'FAILED', 'EXPIRED'] as const).map(
    (status, i): Kind => ({
      name: `v2 ${status.toLowerCase()}`,
      cents: 2048 * 2 ** i,
      status,
      contractVersion: 'v2',
      channel: 'direct',
    })
  ),
  {
    name: 'tab settled',
    cents: 32768,
    status: 'SETTLED',
    contractVersion: 'v2',
    channel: 'tab',
    earningsApplied: true,
  },
  {
    name: 'tab settled, credit not applied yet',
    cents: 65536,
    status: 'SETTLED',
    contractVersion: 'v2',
    channel: 'tab',
  },
  {
    name: 'tab partly paid',
    cents: 131072,
    status: 'SHORTFALL',
    contractVersion: 'v2',
    channel: 'tab',
    earningsApplied: true,
  },
  ...(['ACCEPTED', 'UNPAID', 'VOID_RESET', 'PREPARED', 'EXPIRED'] as const).map(
    (status, i): Kind => ({
      name: `tab ${status.toLowerCase()}`,
      cents: 262144 * 2 ** i,
      status,
      contractVersion: 'v2',
      channel: 'tab',
    })
  ),
]

/** The kinds `countsAsPaid` counts, named, so the test states the rule. */
export const COUNTED = [
  'v1 confirmed',
  'v2 confirmed',
  'v2 batch confirmed',
  'v2 mismatch, paid',
  'v2 mismatch, resolved credit_decoded',
  'tab settled',
]
