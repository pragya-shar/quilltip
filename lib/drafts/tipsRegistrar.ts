/**
 * Turning tips on for a published article: the article is registered so
 * tips reach the writer's confirmed receiving address, signed in the
 * writer's own wallet, only after their press. The registrar itself
 * (`components/write/sheets/tips/registerTips.ts`, with the wallet and the
 * Stellar client) loads on that press; these are the words, the state and
 * the fee rule the Publish sheet shows around it. No React here.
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
  | {
      status: 'failed'
      title: string
      detail: string
      /** The account's code or the step's (`PENDING`, `FEE_ABOVE_CEILING`). */
      code: string | null
    }

export type TipsRegistrar = (input: {
  articleId: string
  convex: ConvexReactClient
  /** Each step; `signing` comes again with the network fee once known. */
  onPhase: (phase: RegistrarPhase, detail?: { feeStroops: string }) => void
  /** Aborted when the writer leaves the step: no further step starts, and
   * the wallet is never asked to sign after it. */
  signal?: AbortSignal
}) => Promise<RegistrarResult>

/**
 * The network tips are on, in the writer's words, from the configured
 * network: "Stellar testnet" on the test network (and a local one, which
 * is a test network too), "Stellar mainnet" on the main one.
 */
export function stellarNetworkName(
  setting: string | undefined = process.env.NEXT_PUBLIC_STELLAR_NETWORK
): string {
  const value = setting?.trim().toUpperCase()
  if (value === 'MAINNET') return 'Stellar mainnet'
  if (value === 'LOCAL') return 'Stellar testnet (a local network)'
  return 'Stellar testnet'
}

/**
 * The most this step lets the network ask as a fee, in stroops: 1 XLM. A
 * registration writes the article's record and its rent; on Stellar
 * testnet such a call costs a few hundredths of an XLM. The ceiling leaves
 * room for many times that, and bounds what a misbehaving network server
 * could otherwise ask (up to the whole balance) before the wallet is asked.
 */
export const FEE_CEILING_STROOPS = 10_000_000

const STROOPS_PER_XLM = 10_000_000

/** A fee in stroops as XLM, as the writer reads it ("0.0123 XLM"). */
export function formatXlm(stroops: string | number): string {
  const value = Number(stroops) / STROOPS_PER_XLM
  const fixed = value.toFixed(7).replace(/0+$/, '').replace(/\.$/, '')
  return `${fixed} XLM`
}

/** The refusal when the fee is past the ceiling (nothing was signed). */
export function feeRefusal(stroops: string): RegistrarResult {
  return {
    status: 'failed',
    code: 'FEE_ABOVE_CEILING',
    title: 'The network asked for too high a fee',
    detail: `It asked for ${formatXlm(stroops)}; this step allows up to ${formatXlm(FEE_CEILING_STROOPS)}. Nothing was signed.`,
  }
}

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
  /** Prepared, not sent: the wallet step was not finished. A new request
   * is accepted from `until` (ms). */
  | { kind: 'unfinished'; until: number }
  /** Sent; waiting until it is confirmed. */
  | { kind: 'confirming' }
  /** The last request failed or expired: tips are off. */
  | { kind: 'failed' }
  /** Held for a check by Quilltip before it can complete. */
  | { kind: 'review' }
  | { kind: 'on' }
  /** Registered, but tips are refused: the article pays `address`, which
   * is no longer the writer's confirmed receiving address. */
  | { kind: 'paused'; address: string | null }

/** The account's record (`chain.articles.getRegistration`), as read here. */
export type Registration = {
  v2Enabled: boolean
  registration: { status: string; authorAddress?: string } | null
  submission: {
    status: string
    needsReview: boolean
    /** Seconds since 1970: the request's time bound. */
    maxTime?: number
  } | null
  payoutOutdated?: boolean
} | null

/** The tips state of a published article, from the account's record. */
export function tipsState(
  registration: Registration | undefined,
  now: number = Date.now()
): TipsState {
  if (registration === undefined) return { kind: 'loading' }
  if (registration === null) return { kind: 'off' }
  if (registration.registration?.status === 'REGISTERED')
    return registration.payoutOutdated
      ? {
          kind: 'paused',
          address: registration.registration.authorAddress ?? null,
        }
      : { kind: 'on' }
  if (!registration.v2Enabled) return { kind: 'not-here' }
  const submission = registration.submission
  if (!submission) return { kind: 'off' }
  if (submission.needsReview) return { kind: 'review' }
  if (submission.status === 'SUBMITTED') return { kind: 'confirming' }
  if (submission.status === 'PREPARED') {
    // Prepared is not sent. Until its time bound a new request is refused.
    const until = (submission.maxTime ?? 0) * 1000
    return until > now ? { kind: 'unfinished', until } : { kind: 'off' }
  }
  if (submission.status === 'FAILED' || submission.status === 'EXPIRED')
    return { kind: 'failed' }
  return { kind: 'off' }
}

export type StepView = {
  /** The Tips row. */
  words: string
  /** Where tips go, under the row, while the action is offered. */
  where: string | null
  action: 'turn-on' | 'try-again' | null
  /** The action is running: the button stays, ignoring presses. */
  busy: boolean
  notice: { tone: 'info' | 'failure'; title?: string; text: string } | null
  /** The way to fix what holds tips back, elsewhere in Quilltip. */
  fix: { label: string; href: string } | null
}

const shortTime = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  })

const OFF = 'Tips are off for this article until you turn them on.'
const CHECKING = 'Checking that tips are on. This can take a minute.'

/**
 * What the Tips step says and offers. The account's record decides, except
 * while this sheet's own request runs, and after it ended without being
 * sent, where the sheet says what happened; never over a request another
 * tab sent, nor over tips that are on.
 */
export function tipsStepView(input: {
  recorded: TipsState
  phase: RegistrarPhase | null
  result: RegistrarResult | null
  feeStroops: string | null
  title: string
  /** The confirmed receiving address, shortened. */
  address: string | null
  /** The network's name (`stellarNetworkName`). */
  network?: string
}): StepView {
  const { recorded, phase, result } = input
  const network = input.network ?? stellarNetworkName()
  const view = (over: Partial<StepView> & { words: string }): StepView => ({
    where: null,
    action: null,
    busy: false,
    notice: null,
    fix: null,
    ...over,
  })
  const where = input.address
    ? `They go to your receiving address ${input.address}. Your wallet asks you to approve this once, from that address.`
    : null

  if (phase)
    return view({
      words:
        phase === 'signing'
          ? `Approve in your wallet: turn on tips for “${input.title.trim() || 'Untitled'}”, paid to ${input.address ?? 'your receiving address'}.${input.feeStroops ? ` Network fee: ${formatXlm(input.feeStroops)} on ${network}.` : ''}`
          : PHASE_WORDS[phase],
      where,
      action: 'turn-on',
      busy: true,
    })

  switch (recorded.kind) {
    case 'loading':
      return view({ words: '' })
    case 'on':
      return view({ words: 'On. You keep 97.5% of every tip.' })
    case 'paused':
      return view({
        words: `Paused. Tips for this article go to ${recorded.address ? short(recorded.address) : 'an address'} that is no longer your confirmed receiving address. Confirm it again to resume them.`,
        fix: {
          label: 'Confirm your receiving address',
          href: '/dashboard/wallet',
        },
      })
    case 'review':
      return view({
        words:
          'Quilltip is checking this request. Tips stay off until it is done.',
      })
    case 'confirming':
      return view({ words: CHECKING })
    case 'not-here':
      return view({
        words: 'Off for this article. They cannot be turned on here yet.',
      })
  }

  // Off, unfinished or failed in the account's record.
  if (result?.status === 'submitted') {
    // Sent from here: checking until the account records how it ended.
    if (recorded.kind !== 'failed') return view({ words: CHECKING })
    return view({
      words: 'Tips are off: the request was sent but not confirmed.',
      where,
      action: 'try-again',
      notice: {
        tone: 'failure',
        title: 'Tips were not turned on',
        text: `${network} did not confirm the request, or it expired. Your article is published; tips are off.`,
      },
    })
  }
  if (result?.status === 'cancelled')
    return view({
      words: OFF,
      where,
      action: 'try-again',
      notice: {
        tone: 'info',
        text: 'Nothing was signed. Your article is published; tips are off.',
      },
    })
  if (result?.status === 'failed') {
    // Refused while a request from before is open: when it ends, from the
    // account's own time bound; without one (this device's clock may run
    // ahead), in a few minutes.
    const open =
      result.code !== 'PENDING'
        ? ''
        : recorded.kind === 'unfinished'
          ? ` The request from before is still open. Try again after ${shortTime(recorded.until)}.`
          : ' The request from before is still open. Try again in a few minutes.'
    return view({
      words: OFF,
      where,
      action: 'try-again',
      notice: {
        tone: 'failure',
        title: result.title,
        text: `${result.detail}${open} Your article is published; tips are off.`,
      },
    })
  }
  if (recorded.kind === 'unfinished')
    return view({
      words: `The wallet step was not finished, so nothing was sent and tips are off. A new request can start after ${shortTime(recorded.until)}.`,
      where,
      action: 'try-again',
    })
  if (recorded.kind === 'failed')
    return view({
      words:
        'Tips are off: the last request to turn them on was not confirmed.',
      where,
      action: 'try-again',
    })
  return view({ words: OFF, where, action: 'turn-on' })
}

function short(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}
