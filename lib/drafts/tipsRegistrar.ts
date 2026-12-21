/**
 * Turning tips on for a published article: the article is registered so
 * tips reach the writer's confirmed receiving address, signed in the
 * writer's own wallet, only after their press. The registrar itself
 * (`components/write/sheets/tips/registerTips.ts`, with the wallet and the
 * Stellar client) loads on that press; these are the words, the state and
 * the fee rule the Publish sheet shows around it. No React here.
 */
import { SUPPORT_PATH } from '@/lib/navigation/supportPath'
import type { ConvexReactClient } from 'convex/react'
import { WRITER_SHARE } from './writerShare'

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
  /** For a move: the writer's confirmed address as this page knows it.
   * A proposal to any other address is refused before a wallet is asked. */
  to?: string
}) => Promise<RegistrarResult>

/**
 * The network tips are on, in the writer's words, from the configured
 * network: "Stellar testnet" on the test network (and a local one, which
 * is a test network too), "Stellar mainnet" on the main one. Unset reads as
 * testnet: the client runs only on testnet or a local network
 * (lib/stellar/config.ts, assertClientNetwork throws for any other).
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
   * is no longer the writer's confirmed receiving address. `move` is where
   * moving it to the confirmed address stands. */
  | { kind: 'paused'; address: string | null; move: MoveState }
  /** The writer has no confirmed receiving address yet. */
  | { kind: 'no-address' }

/**
 * Moving a paused article to the writer's confirmed address: two requests,
 * each in its own wallet. The address the article pays proposes the move
 * (`propose`); the confirmed address accepts it (`accept`).
 */
export type MoveStep = 'propose' | 'accept'
export type MoveState =
  /** Nothing asked yet, or a proposal that lapsed: the move starts. */
  | { stage: 'start'; lapsed: boolean }
  /** Prepared, not sent: a new request is accepted from `until` (ms). */
  | { stage: 'unfinished'; step: MoveStep; until: number }
  /** Sent; waiting until it is confirmed. */
  | { stage: 'checking'; step: MoveStep }
  /** Proposed and confirmed, while the network's latest ledger is read:
   * no acceptance is offered before it says the move is still open. */
  | { stage: 'reading' }
  /** Proposed and confirmed: the confirmed address accepts it next.
   * `failed`: its last acceptance was sent and not confirmed. */
  | { stage: 'accept'; failed: boolean }
  /** The last proposal was sent and not confirmed. */
  | { stage: 'failed' }
  /** Core is paused: no move can be proposed or accepted until it resumes. */
  | { stage: 'held' }

/** The account's state of the step (`publishing.registrationState`). */
export type RegistrationState =
  | { state: 'unavailable'; published: boolean }
  | {
      state: 'not_registered'
      published: boolean
      next: 'publish' | 'verify_wallet' | 'turn_on' | 'retry'
    }
  | { state: 'pending'; published: boolean }
  | { state: 'held_for_review'; published: boolean }
  | { state: 'registered'; published: boolean; payoutOutdated: boolean }

/**
 * Whether the step needs the request's own record as well (the second
 * read, `chain.articles.getRegistration`): only for a request in progress
 * (prepared and not sent, or sent: and until when a new one is refused)
 * and for tips paused (the address they go to).
 */
export function needsRequestDetail(
  state: RegistrationState | null | undefined
): boolean {
  return (
    state?.state === 'pending' ||
    (state?.state === 'registered' && state.payoutOutdated)
  )
}

/** The account's record (`chain.articles.getRegistration`), as read here. */
export type Registration = {
  v2Enabled: boolean
  registration: {
    status: string
    authorAddress?: string
    /** The address a move was proposed to, until it is accepted. */
    pendingAuthor?: string | null
    /** The proposal's last ledger: it can be accepted up to this one. */
    pendingAuthorLiveUntil?: number | null
  } | null
  submission: {
    /** `register`, `author_propose`, `author_accept`… */
    kind?: string
    status: string
    needsReview: boolean
    /** Seconds since 1970: the request's time bound. */
    maxTime?: number
  } | null
  payoutOutdated?: boolean
  /** A move to the writer's confirmed address waits for its acceptance. */
  canAccept?: boolean
  /** A move proposal that can no longer be accepted. */
  moveLapsed?: boolean
  /** Core is paused: it refuses a move until it resumes. */
  corePaused?: boolean
} | null

/**
 * The network's latest ledger as this page read it: a number, `'reading'`
 * while it is asked, or `null` when it could not be read.
 */
export type LedgerRead = number | 'reading' | null

/**
 * Where moving a paused article stands, from the account's record and,
 * when given, the network's latest ledger. The account judges a proposal
 * lapsed by the ledger its indexer last saw, which can be behind the
 * network but never ahead of it: a proposal it calls lapsed has lapsed. One
 * it still offers is checked against the network's own latest ledger
 * first, so an acceptance Core would refuse is never offered. A ledger
 * that could not be read leaves the account's judgment, and the
 * acceptance's own check before anything is signed.
 */
export function moveState(
  detail: Registration | undefined,
  now: number = Date.now(),
  ledger?: LedgerRead
): MoveState {
  const submission = detail?.submission
  const step: MoveStep | null =
    submission?.kind === 'author_propose'
      ? 'propose'
      : submission?.kind === 'author_accept'
        ? 'accept'
        : null
  const liveUntil = detail?.registration?.pendingAuthorLiveUntil
  // Core refuses an acceptance once its ledger is past the last one.
  const pastLastLedger =
    typeof ledger === 'number' && typeof liveUntil === 'number'
      ? ledger > liveUntil
      : false
  const offered = detail?.canAccept === true
  const canAccept = offered && !pastLastLedger
  const lapsed =
    detail?.moveLapsed === true ||
    (!!detail?.registration?.pendingAuthor && pastLastLedger)
  const accept = (failed: boolean): MoveState =>
    ledger === 'reading' ? { stage: 'reading' } : { stage: 'accept', failed }
  if (submission && step && submission.status === 'SUBMITTED')
    return { stage: 'checking', step }
  if (detail?.corePaused === true) return { stage: 'held' }
  if (submission && step) {
    if (submission.status === 'PREPARED') {
      const until = (submission.maxTime ?? 0) * 1000
      if (until > now) return { stage: 'unfinished', step, until }
    }
    if (submission.status === 'FAILED' || submission.status === 'EXPIRED') {
      if (canAccept) return accept(step === 'accept')
      if (step === 'propose') return { stage: 'failed' }
    }
  }
  if (canAccept) return accept(false)
  return { stage: 'start', lapsed }
}

/**
 * The tips state of a published article: the account's state of the step,
 * and, where it needs one (`needsRequestDetail`), the request's record.
 */
export function tipsState(
  state: RegistrationState | null | undefined,
  detail?: Registration | undefined,
  now: number = Date.now(),
  ledger?: LedgerRead
): TipsState {
  if (state === undefined) return { kind: 'loading' }
  if (state === null) return { kind: 'off' }
  switch (state.state) {
    case 'unavailable':
      return { kind: 'not-here' }
    case 'held_for_review':
      return { kind: 'review' }
    case 'registered':
      if (!state.payoutOutdated) return { kind: 'on' }
      // Which wallet the article pays is in its record: not known until
      // that arrives, so no way on is offered before it.
      if (detail === undefined) return { kind: 'loading' }
      return {
        kind: 'paused',
        address: detail?.registration?.authorAddress ?? null,
        move: moveState(detail ?? undefined, now, ledger),
      }
    case 'not_registered':
      if (state.next === 'retry') return { kind: 'failed' }
      if (state.next === 'verify_wallet') return { kind: 'no-address' }
      return { kind: 'off' }
    case 'pending': {
      // Prepared is not sent; until its time bound a new request is
      // refused. Sent: checking until the network answers. Without the
      // request's record, or with a record that has already ended (the two
      // reads have not caught up with each other): not known yet.
      if (detail === undefined) return { kind: 'loading' }
      const submission = detail?.submission
      if (submission?.status === 'PREPARED') {
        const until = (submission.maxTime ?? 0) * 1000
        return until > now ? { kind: 'unfinished', until } : { kind: 'off' }
      }
      if (submission?.status === 'SUBMITTED') return { kind: 'confirming' }
      return { kind: 'loading' }
    }
  }
}

export type StepView = {
  /** The Tips row. */
  words: string
  /** Where tips go, under the row, while the action is offered. */
  where: string | null
  /** `move` and `accept`: the two steps of moving a paused article. */
  action: 'turn-on' | 'try-again' | 'move' | 'accept' | null
  /** The action is running: the button stays, ignoring presses. */
  busy: boolean
  notice: { tone: 'info' | 'failure'; title?: string; text: string } | null
  /** The way to fix what holds tips back, elsewhere in Quilltip. */
  fix: { label: string; href: string } | null
  /** Confirm the earnings wallet (the Pocket's sheet, over this step):
   * the button's words, or null. */
  wallet: string | null
  /** A quiet line under the action (the testnet line). */
  foot: string | null
}

const shortTime = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  })

const OFF = 'Tips are off for this article until you turn them on.'
const CHECKING = 'Checking that tips are on. This can take a minute.'
const REVIEW =
  'Quilltip is checking this request. Tips stay off until it is done.'
const KEEP = `You keep ${WRITER_SHARE} of every tip.`
/** The Tips row while signed out, where no share can be promised yet
 * (lib/drafts/tipsRow.ts says when it can). */
export const SIGNED_OUT_TIPS = 'Shown once you are signed in'
/** Where this deployment cannot register articles for tips: before
 * publishing (the Tips row) and after (no promise, no date, no share). */
export const TIPS_NOT_HERE = 'Not available right now'
export const TIPS_NOT_HERE_STEP =
  'Readers can read this article and keep its lines. Tips are not available on Quilltip right now.'
/** A writer with no confirmed earnings address, before publishing: no
 * wallet word on the way to a first article, and nothing to do yet. */
export const NEEDS_ADDRESS = 'Set up after publishing'
/** The same writer, once published: the step offers `SET_UP_TIPS`, which
 * opens the Pocket's earnings wallet sheet. The word "wallet" first
 * appears there, after the writer's own press. */
export const NEEDS_ADDRESS_STEP =
  'Your article is published. Tips are off until you set them up.'
/** A writer who signed in with email and has no wallet yet: the same
 * sentence and the same button as any writer with no wallet. */
export const EMAIL_NO_TIPS_STEP = NEEDS_ADDRESS_STEP
/** The quiet button that opens the Pocket's earnings wallet sheet
 * (components/pocket/sheetIds.ts `WALLET_SHEET`) for a writer with none. */
export const SET_UP_TIPS = 'Set up tips'
/** The same sheet's button for a writer whose wallet changed (paused
 * tips), the same words as lib/pocket/earningsWallet.ts
 * `CONFIRM_WALLET_LABEL`. */
export const CONFIRM_WALLET = 'Confirm your earnings wallet'
/** Under Turn on tips, once, quiet: the one testnet line of the sheet. */
export const TESTNET_FOOT = 'Stellar testnet. No cash value.'
/** The step's code for a writer whose browser has no wallet that works on
 * this page (the picker closed with none to choose). */
export const NO_WALLET = 'NO_WALLET'

/**
 * The Tips row of the Publish sheet, before publishing: what is true now,
 * and only a step this deployment can take. `state` is the account's
 * (`publishing.registrationState`, undefined while it loads);
 * `addressConfirmed`, whether the writer has a confirmed receiving address.
 * Null while either is not known: the row says nothing yet.
 */
export function tipsBeforePublishing(
  state: RegistrationState | null | undefined,
  addressConfirmed: boolean | undefined
): string | null {
  if (state === undefined || addressConfirmed === undefined) return null
  switch (state?.state) {
    case 'unavailable':
      return TIPS_NOT_HERE
    case 'registered':
      return state.payoutOutdated
        ? 'Paused: they go to an address that is no longer your confirmed one.'
        : `On. ${KEEP}`
    case 'pending':
      return CHECKING
    case 'held_for_review':
      return REVIEW
  }
  return addressConfirmed
    ? `Off until you turn them on, right after publishing. ${KEEP}`
    : NEEDS_ADDRESS
}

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
  /** The writer has no wallet at all (`walletLink.getMyWalletLink`
   * 'none'): an email sign-in. */
  noWallet?: boolean
  /** Which request `phase` and `result` are of: turning tips on (the
   * default) or a step of moving a paused article. */
  run?: 'turn-on' | MoveStep
}): StepView {
  const { recorded, phase, result } = input
  const network = input.network ?? stellarNetworkName()
  const view = (over: Partial<StepView> & { words: string }): StepView => ({
    where: null,
    action: null,
    busy: false,
    notice: null,
    fix: null,
    wallet: null,
    ...over,
    // The testnet line goes under the action, once, wherever one is offered.
    foot: over.foot ?? (over.action ? TESTNET_FOOT : null),
  })
  const where = input.address
    ? `They go to your receiving address ${input.address}. Your wallet asks you to approve this once, from that address.`
    : null

  // "No longer your wallet" is said only while it is true: the address the
  // article pays differs from the confirmed one this page shows. Equal, the
  // account has not caught up with a wallet confirmed again yet.
  if (
    recorded.kind === 'paused' &&
    recorded.address &&
    input.address &&
    short(recorded.address) === input.address
  )
    return view({ words: CHECKING })
  if (recorded.kind === 'paused' && recorded.address && input.address)
    return pausedView(
      { ...input, recorded, network },
      recorded.address,
      input.address,
      view
    )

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

  // This device's own outcome, when nothing was sent from here, is said
  // while the account's record of the request is still arriving: the
  // action stays where the writer's focus is.
  const ownUnsent = result !== null && result.status !== 'submitted'
  switch (recorded.kind) {
    case 'loading':
      if (ownUnsent) break
      return view({ words: '' })
    case 'on':
      return view({ words: `On. ${KEEP}` })
    case 'paused':
      // The article pays the wallet it was turned on for. Confirming that
      // wallet again resumes its tips; with no address known, no way is
      // offered.
      return recorded.address
        ? view({
            words: `Tips for this article are paused. They go to ${short(recorded.address)}, which is no longer your confirmed wallet for earnings. Confirm ${short(recorded.address)} again to resume them.`,
            wallet: CONFIRM_WALLET,
          })
        : view({
            words:
              'Tips for this article are paused. They go to a wallet that is no longer your confirmed wallet for earnings.',
            fix: { label: 'Get help', href: SUPPORT_PATH },
          })
    case 'no-address':
      return view({
        words: input.noWallet ? EMAIL_NO_TIPS_STEP : NEEDS_ADDRESS_STEP,
        wallet: SET_UP_TIPS,
      })
    case 'review':
      return view({ words: REVIEW })
    case 'confirming':
      return view({ words: CHECKING })
    case 'not-here':
      return view({ words: TIPS_NOT_HERE_STEP })
  }

  // No wallet that works in this browser: said once, and the way on is to
  // the article.
  if (result?.status === 'failed' && result.code === NO_WALLET)
    return view({
      words:
        'Tips are off. No wallet that can turn them on works in this browser.',
    })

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
        text: `${network} did not confirm the request, or the request ran out of time. Your article is published; tips are off.`,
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
  return view({ words: `${OFF} ${KEEP}`, where, action: 'turn-on' })
}

/**
 * A paused article the writer can move to their confirmed address (`to`,
 * shortened): the address it pays (`from`) proposes the move, then `to`
 * accepts it, each in its own wallet. While neither has been asked the
 * step also says what happens without `from`, with Get help.
 */
function pausedView(
  input: {
    recorded: Extract<TipsState, { kind: 'paused' }>
    phase: RegistrarPhase | null
    result: RegistrarResult | null
    feeStroops: string | null
    title: string
    network: string
    run?: 'turn-on' | MoveStep
  },
  fromAddress: string,
  to: string,
  view: (over: Partial<StepView> & { words: string }) => StepView
): StepView {
  const from = short(fromAddress)
  const move = input.recorded.move
  const run: MoveStep = input.run === 'accept' ? 'accept' : 'propose'
  const title = input.title.trim() || 'Untitled'
  const fee = input.feeStroops
    ? ` Network fee: ${formatXlm(input.feeStroops)} on ${input.network}.`
    : ''
  const lost = `If you no longer have ${from}, tips for this article cannot move.`
  const help = { label: 'Get help', href: SUPPORT_PATH }
  const action = (step: MoveStep) => (step === 'propose' ? 'move' : 'accept')

  if (input.phase)
    return view({
      words:
        input.phase === 'connecting'
          ? `Choose the wallet that holds ${run === 'propose' ? from : to}.`
          : input.phase === 'signing'
            ? run === 'propose'
              ? `Approve in your wallet: move tips for “${title}” from ${from} to ${to}.${fee}`
              : `Approve in your wallet: accept tips for “${title}” at ${to}.${fee}`
            : PHASE_WORDS[input.phase],
      action: action(run),
      busy: true,
    })

  // This device's own request, while the account's record has not caught
  // up with it: sent, it is being checked; not sent, it is said once. Only
  // a step of the move counts: turning tips on was another request.
  const result =
    input.run === 'propose' || input.run === 'accept' ? input.result : null
  const sameStep =
    (run === 'propose' &&
      (move.stage === 'start' ||
        move.stage === 'failed' ||
        (move.stage === 'unfinished' && move.step === 'propose'))) ||
    (run === 'accept' &&
      (move.stage === 'accept' ||
        (move.stage === 'unfinished' && move.step === 'accept')))
  const checking = (step: MoveStep) =>
    view({
      words:
        step === 'propose'
          ? `Checking the move from ${from}. This can take a minute.`
          : `Checking that tips go to ${to}. This can take a minute.`,
    })
  if (result?.status === 'submitted' && sameStep && move.stage !== 'failed')
    return checking(run)
  // Core refuses an acceptance of a move that is no longer open (error 19)
  // whether it lapsed, was cancelled or was replaced: it cannot tell them
  // apart, so neither do these words. The account's own MOVE_LAPSED is a
  // known lapse. Either way the move starts again from the old address.
  const code = result?.status === 'failed' ? result.code : null
  const notOpen =
    run === 'accept' && (code === 'NoPendingAuthor' || code === 'MOVE_LAPSED')
  const onHold = code === 'PAUSED' || code === 'EnforcedPause'
  const notice: StepView['notice'] = notOpen
    ? {
        tone: 'failure',
        title: 'This move is no longer open',
        text: `Start it again with ${from}. Nothing was signed.`,
      }
    : onHold
      ? {
          tone: 'info',
          title: 'Moving tips is on hold',
          text: `Tipping is paused on ${input.network}. Nothing was signed. Tips for this article stay paused.`,
        }
      : !sameStep || !result || result.status === 'submitted'
        ? null
        : result.status === 'cancelled'
          ? {
              tone: 'info',
              text: 'Nothing was signed. Tips for this article stay paused.',
            }
          : {
              tone: 'failure',
              title: result.title,
              text: `${result.detail} Tips for this article stay paused.`,
            }

  // A move found no longer open starts again, whatever the record says yet.
  const shown: MoveState =
    notOpen && (move.stage === 'accept' || move.stage === 'reading')
      ? { stage: 'start', lapsed: false }
      : move
  switch (shown.stage) {
    case 'checking':
      return checking(shown.step)
    case 'held':
      return view({
        words: `Tips for this article are paused. They go to ${from}, which is no longer your wallet for earnings. Moving them to ${to} is on hold while tipping is paused on ${input.network}. Nothing is asked of your wallet until it resumes.`,
        where: lost,
        fix: help,
      })
    case 'unfinished':
      return view({
        words: `The wallet step was not finished, so nothing was sent. Tips for this article stay paused. A new request can start after ${shortTime(shown.until)}.`,
        action: action(shown.step),
        notice,
      })
    case 'reading':
      return view({
        words: `${from} confirmed the move. Checking that it can still be accepted.`,
      })
    case 'accept':
      return view({
        words: `${from} confirmed the move. Accept it with ${to} to resume tips for this article.`,
        action: 'accept',
        notice: notice ?? (shown.failed ? notConfirmed(input.network) : null),
      })
    case 'failed':
    case 'start':
      return view({
        words: `Tips for this article are paused. They go to ${from}, which is no longer your wallet for earnings. To move them to ${to}, ${from} confirms the move first, then ${to} accepts it. Each asks your wallet once and costs a network fee on ${input.network}.`,
        where: `${shown.stage === 'start' && shown.lapsed && !notOpen ? 'The last move was not accepted in time, so it starts again. ' : ''}${lost}`,
        action: 'move',
        fix: help,
        notice:
          notice ??
          (shown.stage === 'failed' ? notConfirmed(input.network) : null),
      })
  }
}

function notConfirmed(network: string): StepView['notice'] {
  return {
    tone: 'failure',
    title: 'The move was not confirmed',
    text: `${network} did not confirm the request, or the request ran out of time. Tips for this article stay paused.`,
  }
}

function short(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}
