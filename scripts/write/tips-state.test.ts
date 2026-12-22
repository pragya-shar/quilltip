import { describe, expect, it } from 'vitest'
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import {
  moveState,
  type LedgerRead,
  type MoveState,
  feeRefusal,
  formatXlm,
  needsRequestDetail,
  stellarNetworkName,
  tipsState,
  tipsStepView,
  type Registration,
  type RegistrationState,
  type RegistrarResult,
  type TipsState,
} from '../../lib/drafts/tipsRegistrar'

const NOW = Date.UTC(2026, 10, 28, 9, 0, 0)
const reg = (
  submission: {
    status: string
    maxTime?: number
    needsReview?: boolean
  } | null,
  registration: { status: string; authorAddress?: string } | null = null,
  extra: Partial<NonNullable<Registration>> = {}
): Registration => ({
  v2Enabled: true,
  registration,
  submission: submission ? { needsReview: false, ...submission } : null,
  ...extra,
})
/** The account's state of the step, as `publishing.registrationState`
 * derives it from the same record. */
function fromRecord(
  r: Registration | undefined
): RegistrationState | null | undefined {
  if (r === undefined) return undefined
  if (r === null) return null
  if (!r.v2Enabled) return { state: 'unavailable', published: true }
  if (r.registration?.status === 'REGISTERED')
    return {
      state: 'registered',
      published: true,
      payoutOutdated: r.payoutOutdated === true,
    }
  if (r.submission?.needsReview)
    return { state: 'held_for_review', published: true }
  if (r.submission && ['PREPARED', 'SUBMITTED'].includes(r.submission.status))
    return { state: 'pending', published: true }
  return {
    state: 'not_registered',
    published: true,
    next: r.submission ? 'retry' : 'turn_on',
  }
}
/** The step's state from one record: the account's state, and the record
 * as the second read. */
const stateOf = (r: Registration | undefined, now: number) =>
  tipsState(fromRecord(r), r ?? undefined, now)

const view = (
  recorded: TipsState,
  result: RegistrarResult | null = null,
  over: Partial<Parameters<typeof tipsStepView>[0]> = {}
) =>
  tipsStepView({
    recorded,
    phase: null,
    result,
    feeStroops: null,
    title: 'The shelf',
    address: 'GABC…WXYZ',
    ...over,
  })

describe('the tips state, from the account’s record', () => {
  it('reads every state', () => {
    expect(stateOf(undefined, NOW)).toEqual({ kind: 'loading' })
    expect(stateOf(null, NOW)).toEqual({ kind: 'off' })
    expect(stateOf(reg(null), NOW)).toEqual({ kind: 'off' })
    expect(
      stateOf({ ...reg(null)!, v2Enabled: false } as Registration, NOW)
    ).toEqual({
      kind: 'not-here',
    })
    expect(
      stateOf(reg({ status: 'CONFIRMED' }, { status: 'REGISTERED' }), NOW)
    ).toEqual({ kind: 'on' })
    expect(stateOf(reg({ status: 'SUBMITTED' }), NOW)).toEqual({
      kind: 'confirming',
    })
    expect(
      stateOf(reg({ status: 'SUBMITTED', needsReview: true }), NOW)
    ).toEqual({ kind: 'review' })
    expect(stateOf(reg({ status: 'FAILED' }), NOW)).toEqual({
      kind: 'failed',
    })
    expect(stateOf(reg({ status: 'EXPIRED' }), NOW)).toEqual({
      kind: 'failed',
    })
  })

  it('the two reads not yet agreeing (still pending, the request already ended): not known yet, and the writer keeps the action', () => {
    const published = true
    for (const status of ['FAILED', 'EXPIRED', 'CANCELLED']) {
      const recorded = tipsState(
        { state: 'pending', published },
        reg({ status }) ?? undefined,
        NOW
      )
      expect(recorded).toEqual({ kind: 'loading' })
      // This device's own cancel is said, with the button kept where the
      // writer's focus returns.
      expect(view(recorded, { status: 'cancelled' }).action).toBe('try-again')
    }
    expect(
      tipsState(
        { state: 'pending', published },
        reg({ status: 'SUBMITTED' }) ?? undefined,
        NOW
      )
    ).toEqual({ kind: 'confirming' })
  })

  it('a request prepared and not sent is not a submission: unfinished until its time bound, then off', () => {
    const maxTime = Math.floor(NOW / 1000) + 240
    expect(stateOf(reg({ status: 'PREPARED', maxTime }), NOW)).toEqual({
      kind: 'unfinished',
      until: maxTime * 1000,
    })
    expect(
      stateOf(reg({ status: 'PREPARED', maxTime }), maxTime * 1000 + 1)
    ).toEqual({ kind: 'off' })
  })

  it('registered but paying an address no longer confirmed is paused, not on', () => {
    const address = `G${'A'.repeat(51)}WXYZ`
    expect(
      stateOf(
        reg(
          { status: 'CONFIRMED' },
          { status: 'REGISTERED', authorAddress: address },
          { payoutOutdated: true }
        ),
        NOW
      )
    ).toEqual({
      kind: 'paused',
      address,
      move: { stage: 'start', lapsed: false },
    })
  })
})

describe('the account’s state of the step', () => {
  it('reads publishing.registrationState, with the request’s record only where needed', () => {
    const published = true
    expect(tipsState({ state: 'unavailable', published })).toEqual({
      kind: 'not-here',
    })
    expect(
      tipsState({ state: 'not_registered', published, next: 'turn_on' })
    ).toEqual({ kind: 'off' })
    expect(
      tipsState({ state: 'not_registered', published, next: 'retry' })
    ).toEqual({ kind: 'failed' })
    expect(
      tipsState({ state: 'not_registered', published, next: 'verify_wallet' })
    ).toEqual({ kind: 'no-address' })
    expect(tipsState({ state: 'held_for_review', published })).toEqual({
      kind: 'review',
    })
    expect(
      tipsState({ state: 'registered', published, payoutOutdated: false })
    ).toEqual({ kind: 'on' })
    // Paused before its record arrives: not known yet, so no way on is
    // offered that the record could change.
    const outdated = {
      state: 'registered' as const,
      published,
      payoutOutdated: true,
    }
    expect(tipsState(outdated)).toEqual({ kind: 'loading' })
    // Its record names no address: paused, with words without one.
    const paused = tipsState(outdated, {
      v2Enabled: true,
      registration: { status: 'REGISTERED' },
      submission: null,
    })
    expect(paused).toEqual({
      kind: 'paused',
      address: null,
      move: { stage: 'start', lapsed: false },
    })
    expect(view(paused).words).toBe(
      'Tips for this article are paused. They go to a wallet that is no longer your confirmed wallet for earnings.'
    )
    // Which wallet is not known yet: no wallet to confirm, and help.
    expect(view(paused).wallet).toBeNull()
    expect(view(paused).fix).toEqual({ label: 'Get help', href: '/support' })
    // Pending before its record arrives: not known yet.
    expect(tipsState({ state: 'pending', published })).toEqual({
      kind: 'loading',
    })
    // The second read only for a request in progress and for paused tips.
    expect(needsRequestDetail({ state: 'pending', published })).toBe(true)
    expect(
      needsRequestDetail({
        state: 'registered',
        published,
        payoutOutdated: true,
      })
    ).toBe(true)
    expect(
      needsRequestDetail({
        state: 'registered',
        published,
        payoutOutdated: false,
      })
    ).toBe(false)
    expect(
      needsRequestDetail({ state: 'not_registered', published, next: 'retry' })
    ).toBe(false)
    expect(needsRequestDetail(undefined)).toBe(false)
    // No receiving address: says so; no link to the earlier pages while
    // the new app has no step to add one.
    expect(view({ kind: 'no-address' }).fix).toBeNull()
  })
})

describe('what the step says and offers', () => {
  it('sent from here and then failed or expired: says tips are off and offers the action again', () => {
    const submitted: RegistrarResult = { status: 'submitted' }
    for (const status of ['FAILED', 'EXPIRED']) {
      const shown = view(stateOf(reg({ status }), NOW), submitted)
      expect(shown.words, status).toBe(
        'Tips are off: the request was sent but not confirmed.'
      )
      expect(shown.action, status).toBe('try-again')
      expect(shown.notice?.text, status).toMatch(/did not confirm the request/)
    }
  })

  it('sent from here: checking while the account has not recorded how it ended', () => {
    const submitted: RegistrarResult = { status: 'submitted' }
    for (const recorded of [
      stateOf(reg(null), NOW),
      stateOf(
        reg({ status: 'PREPARED', maxTime: Math.floor(NOW / 1000) + 60 }),
        NOW
      ),
      stateOf(reg({ status: 'SUBMITTED' }), NOW),
    ]) {
      const shown = view(recorded, submitted)
      expect(shown.words).toBe(
        'Checking that tips are on. This can take a minute.'
      )
      expect(shown.action).toBeNull()
    }
  })

  it('cancelled here, then another tab sent a request: checking, never "off"', () => {
    const shown = view(stateOf(reg({ status: 'SUBMITTED' }), NOW), {
      status: 'cancelled',
    })
    expect(shown.words).toBe(
      'Checking that tips are on. This can take a minute.'
    )
    expect(shown.action).toBeNull()
    expect(shown.notice).toBeNull()
  })

  it('cancelled here while the account’s record of the request is still arriving: said, and the action stays where focus is', () => {
    const shown = view({ kind: 'loading' }, { status: 'cancelled' })
    expect(shown.action).toBe('try-again')
    expect(shown.notice?.text).toBe(
      'Nothing was signed. Your article is published; tips are off.'
    )
    // With nothing of its own to say, it waits for the account.
    expect(view({ kind: 'loading' }).action).toBeNull()
  })

  it('after a reload before signing: says the wallet step was not finished and offers the action', () => {
    const maxTime = Math.floor(NOW / 1000) + 240
    const shown = view(stateOf(reg({ status: 'PREPARED', maxTime }), NOW))
    expect(shown.words).toMatch(/^The wallet step was not finished/)
    expect(shown.words).toMatch(/A new request can start after \d\d:\d\d\./)
    expect(shown.action).toBe('try-again')
    // Pressed too soon: the account refuses, and the step says when.
    const refused = view(stateOf(reg({ status: 'PREPARED', maxTime }), NOW), {
      status: 'failed',
      code: 'PENDING',
      title: 'Quilltip could not prepare this',
      detail: 'A transaction for this article is still in progress.',
    })
    expect(refused.notice?.text).toMatch(
      /The request from before is still open\. Try again after \d\d:\d\d\./
    )
    expect(refused.action).toBe('try-again')
  })

  it('refused while an earlier request is open and this device’s clock runs ahead: says to try again in a few minutes', () => {
    const refused = view(stateOf(reg(null), NOW), {
      status: 'failed',
      code: 'PENDING',
      title: 'Quilltip could not prepare this',
      detail: 'A transaction for this article is still in progress.',
    })
    expect(refused.notice?.text).toMatch(
      /still open\. Try again in a few minutes\./
    )
  })

  it('names the configured network, and says testnet on the test network', () => {
    expect(stellarNetworkName('TESTNET')).toBe('Stellar testnet')
    expect(stellarNetworkName(undefined)).toBe('Stellar testnet')
    expect(stellarNetworkName('LOCAL')).toMatch(/testnet/)
    expect(stellarNetworkName('MAINNET')).toBe('Stellar mainnet')
    const signing = view({ kind: 'off' }, null, {
      phase: 'signing',
      feeStroops: '100',
      network: stellarNetworkName('MAINNET'),
    })
    expect(signing.words).toMatch(/on Stellar mainnet\.$/)
  })

  it('paused with no confirmed wallet: says why, and offers to confirm that wallet again, with no link to the earlier pages and no Turn on tips', () => {
    const shown = view(
      {
        kind: 'paused',
        address: `G${'A'.repeat(51)}WXYZ`,
        move: { stage: 'start', lapsed: false },
      },
      null,
      { address: null }
    )
    expect(shown.words).toBe(
      'Tips for this article are paused. They go to GAAA…WXYZ, which is no longer your confirmed wallet for earnings. Confirm GAAA…WXYZ again to resume them.'
    )
    expect(shown.wallet).toBe('Confirm your earnings wallet')
    expect(shown.fix).toBeNull()
    expect(shown.action).toBeNull()
  })

  it('on only when the account says registered', () => {
    expect(view({ kind: 'on' }).words).toBe('On. You keep 97.5% of every tip.')
    expect(view({ kind: 'confirming' }).words).not.toMatch(/^On\./)
  })

  it('while signing, says what is signed and the network fee', () => {
    const shown = view({ kind: 'off' }, null, {
      phase: 'signing',
      feeStroops: '120100',
    })
    expect(shown.words).toBe(
      'Approve in your wallet: turn on tips for “The shelf”, paid to GABC…WXYZ. Network fee: 0.01201 XLM on Stellar testnet.'
    )
    expect(shown.busy).toBe(true)
  })

  it('a fee past the ceiling is refused in plain words, and the action is offered again', () => {
    const refused = feeRefusal(
      (FEE_CEILING_STROOPS + BigInt(1)).toString(),
      'turning on tips for this article'
    )
    expect(refused).toEqual({
      status: 'failed',
      code: 'FEE_ABOVE_CEILING',
      title: 'The network fee is far above normal',
      detail:
        'The Stellar testnet fee for turning on tips for this article is 1.01 XLM right now. Nothing was sent. Try again later.',
    })
    const shown = view({ kind: 'failed' }, refused)
    expect(shown.notice?.text).toBe(
      'The Stellar testnet fee for turning on tips for this article is 1.01 XLM right now. Nothing was sent. Try again later. Your article is published; tips are off.'
    )
    expect(shown.action).toBe('try-again')
  })

  it('a fee past the ceiling names a move as a move, and the site’s own network', () => {
    const before = process.env.NEXT_PUBLIC_STELLAR_NETWORK
    process.env.NEXT_PUBLIC_STELLAR_NETWORK = 'LOCAL'
    try {
      expect(feeRefusal('334912345', 'moving this article’s tips').detail).toBe(
        'The Stellar testnet (a local network) fee for moving this article’s tips is 33.5 XLM right now. Nothing was sent. Try again later.'
      )
    } finally {
      if (before === undefined) delete process.env.NEXT_PUBLIC_STELLAR_NETWORK
      else process.env.NEXT_PUBLIC_STELLAR_NETWORK = before
    }
  })

  it('writes fees as XLM', () => {
    expect(formatXlm('100')).toBe('0.00001 XLM')
    expect(formatXlm(10_000_000)).toBe('1 XLM')
    expect(formatXlm('0')).toBe('0 XLM')
  })
})

describe('moving a paused article to the confirmed wallet', () => {
  const OLD = `GOLD${'A'.repeat(48)}WXYZ`
  const registered = { status: 'REGISTERED', authorAddress: OLD }
  const at = (
    submission: { kind: string; status: string; maxTime?: number } | null,
    extra: Partial<NonNullable<Registration>> = {}
  ) =>
    moveState(
      reg(submission, registered, { payoutOutdated: true, ...extra }) ??
        undefined,
      NOW
    )
  const paused = (move: MoveState): TipsState => ({
    kind: 'paused',
    address: OLD,
    move,
  })
  const maxTime = NOW / 1000 + 120

  it('reads where the move stands from the account’s record', () => {
    expect(at(null)).toEqual({ stage: 'start', lapsed: false })
    // Turning tips on was the last request: nothing of a move yet.
    expect(at({ kind: 'register', status: 'CONFIRMED' })).toEqual({
      stage: 'start',
      lapsed: false,
    })
    expect(at({ kind: 'author_propose', status: 'SUBMITTED' })).toEqual({
      stage: 'checking',
      step: 'propose',
    })
    expect(at({ kind: 'author_propose', status: 'PREPARED', maxTime })).toEqual(
      { stage: 'unfinished', step: 'propose', until: maxTime * 1000 }
    )
    // Past its time bound, a prepared request no longer holds the step.
    expect(
      at({ kind: 'author_propose', status: 'PREPARED', maxTime: NOW / 1000 })
    ).toEqual({ stage: 'start', lapsed: false })
    expect(at({ kind: 'author_propose', status: 'FAILED' })).toEqual({
      stage: 'failed',
    })
    expect(
      at({ kind: 'author_propose', status: 'CONFIRMED' }, { canAccept: true })
    ).toEqual({ stage: 'accept', failed: false })
    expect(at({ kind: 'author_accept', status: 'SUBMITTED' })).toEqual({
      stage: 'checking',
      step: 'accept',
    })
    expect(
      at({ kind: 'author_accept', status: 'EXPIRED' }, { canAccept: true })
    ).toEqual({ stage: 'accept', failed: true })
    // A proposal no longer accepted in time: the move starts again.
    expect(
      at({ kind: 'author_propose', status: 'CONFIRMED' }, { moveLapsed: true })
    ).toEqual({ stage: 'start', lapsed: true })
  })

  it('offers an acceptance only once the network’s own ledger says the move is open', () => {
    const waiting = (ledger: LedgerRead | undefined) =>
      moveState(
        reg(
          { status: 'CONFIRMED', kind: 'author_propose' } as never,
          {
            ...registered,
            pendingAuthor: `GABC${'B'.repeat(48)}WXYZ`,
            pendingAuthorLiveUntil: 6_100_000,
          } as never,
          { payoutOutdated: true, canAccept: true, moveLapsed: false }
        ) ?? undefined,
        NOW,
        ledger
      )
    // While the ledger is read, no acceptance is offered.
    expect(waiting('reading')).toEqual({ stage: 'reading' })
    // Up to and at its last ledger, Core accepts it.
    expect(waiting(6_099_000)).toEqual({ stage: 'accept', failed: false })
    expect(waiting(6_100_000)).toEqual({ stage: 'accept', failed: false })
    // Past it, the indexer behind: the move starts again.
    expect(waiting(6_100_001)).toEqual({ stage: 'start', lapsed: true })
    // Not read: the account's judgment, and the acceptance's own check.
    expect(waiting(null)).toEqual({ stage: 'accept', failed: false })
    expect(waiting(undefined)).toEqual({ stage: 'accept', failed: false })
    // A proposal the account calls lapsed has lapsed, whatever is read.
    expect(
      moveState(
        reg(
          { status: 'CONFIRMED', kind: 'author_propose' } as never,
          { ...registered, pendingAuthorLiveUntil: 6_100_000 } as never,
          { payoutOutdated: true, canAccept: false, moveLapsed: true }
        ) ?? undefined,
        NOW,
        6_000_000
      )
    ).toEqual({ stage: 'start', lapsed: true })
    const reading = view(paused({ stage: 'reading' }))
    expect(reading.words).toBe(
      'GOLD…WXYZ confirmed the move. Checking that it can still be accepted.'
    )
    expect(reading.action).toBeNull()
  })

  it('offers the move, says who asks what, and what holds without the old wallet', () => {
    const shown = view(paused({ stage: 'start', lapsed: false }))
    expect(shown.words).toBe(
      'Tips for this article are paused. They go to GOLD…WXYZ, which is no longer your wallet for earnings. To move them to GABC…WXYZ, GOLD…WXYZ confirms the move first, then GABC…WXYZ accepts it. Each asks your wallet once and costs a network fee on Stellar testnet.'
    )
    expect(shown.where).toBe(
      'If you no longer have GOLD…WXYZ, tips for this article cannot move.'
    )
    expect(shown.action).toBe('move')
    expect(shown.fix).toEqual({ label: 'Get help', href: '/support' })
    expect(shown.foot).toBe('Stellar testnet. No cash value.')
    expect(shown.wallet).toBeNull()
    expect(view(paused({ stage: 'start', lapsed: true })).where).toBe(
      'The last move was not accepted in time, so it starts again. If you no longer have GOLD…WXYZ, tips for this article cannot move.'
    )
  })

  it('asks each wallet for its own step, with the fee', () => {
    const start = paused({ stage: 'start', lapsed: false })
    expect(
      view(start, null, { phase: 'connecting', run: 'propose' }).words
    ).toBe('Choose the wallet that holds GOLD…WXYZ.')
    const proposing = view(start, null, {
      phase: 'signing',
      run: 'propose',
      feeStroops: '120000',
      network: 'Stellar testnet',
    })
    expect(proposing.words).toBe(
      'Approve in your wallet: move tips for “The shelf” from GOLD…WXYZ to GABC…WXYZ. Network fee: 0.012 XLM on Stellar testnet.'
    )
    expect(proposing).toMatchObject({ action: 'move', busy: true })
    const accept = paused({ stage: 'accept', failed: false })
    expect(view(accept).words).toBe(
      'GOLD…WXYZ confirmed the move. Accept it with GABC…WXYZ to resume tips for this article.'
    )
    expect(view(accept).action).toBe('accept')
    expect(
      view(accept, null, { phase: 'connecting', run: 'accept' }).words
    ).toBe('Choose the wallet that holds GABC…WXYZ.')
    expect(view(accept, null, { phase: 'signing', run: 'accept' }).words).toBe(
      'Approve in your wallet: accept tips for “The shelf” at GABC…WXYZ.'
    )
  })

  it('an acceptance found no longer open starts the move again, and says no more than Core knows', () => {
    const failed = (code: string): RegistrarResult => ({
      status: 'failed',
      code,
      title: 'Stellar testnet would refuse this',
      detail: 'No move to this wallet is waiting. Nothing was signed.',
    })
    for (const code of ['NoPendingAuthor', 'MOVE_LAPSED']) {
      for (const move of [
        { stage: 'accept', failed: false } as const,
        { stage: 'reading' } as const,
        { stage: 'start', lapsed: true } as const,
      ]) {
        const shown = view(paused(move), failed(code), { run: 'accept' })
        expect(shown.notice).toEqual({
          tone: 'failure',
          title: 'This move is no longer open',
          text: 'Start it again with GOLD…WXYZ. Nothing was signed.',
        })
        expect(shown.action).toBe('move')
        expect(shown.where).toBe(
          'If you no longer have GOLD…WXYZ, tips for this article cannot move.'
        )
        expect(JSON.stringify(shown)).not.toMatch(/expired|in time/)
      }
    }
    // The same code from a proposal is not a closed move: said as it came.
    expect(
      view(
        paused({ stage: 'start', lapsed: false }),
        failed('NoPendingAuthor'),
        { run: 'propose' }
      ).notice?.title
    ).toBe('Stellar testnet would refuse this')
  })

  it('never says the article pays a wallet that is no longer yours while it is the confirmed one', () => {
    // The record still says paused; the wallet it pays is confirmed again.
    const shown = view(paused({ stage: 'start', lapsed: false }), null, {
      address: 'GOLD…WXYZ',
    })
    expect(shown.words).toBe(view({ kind: 'confirming' } as TipsState).words)
    expect(JSON.stringify(shown)).not.toMatch(/no longer your/)
    expect(shown.action).toBeNull()
  })

  it('the request that turned tips on is not taken for a step of the move', () => {
    const start = paused({ stage: 'start', lapsed: false })
    for (const run of ['turn-on', undefined] as const) {
      const shown = view(start, { status: 'submitted' }, { run })
      expect(shown.words).toMatch(/^Tips for this article are paused\./)
      expect(shown.action).toBe('move')
      expect(shown.notice).toBeNull()
    }
  })

  it('while Core is paused, asks nothing of a wallet and says why', () => {
    const OLD_REG = { ...registered, pendingAuthorLiveUntil: 6_100_000 }
    const held = (submission: { kind: string; status: string } | null) =>
      moveState(
        reg(submission as never, OLD_REG as never, {
          payoutOutdated: true,
          canAccept: true,
          corePaused: true,
        }) ?? undefined,
        NOW,
        6_000_000
      )
    expect(held(null)).toEqual({ stage: 'held' })
    expect(held({ kind: 'author_propose', status: 'CONFIRMED' })).toEqual({
      stage: 'held',
    })
    // A request already sent is still checked.
    expect(held({ kind: 'author_accept', status: 'SUBMITTED' })).toEqual({
      stage: 'checking',
      step: 'accept',
    })
    const shown = view(paused({ stage: 'held' }))
    expect(shown.words).toBe(
      'Tips for this article are paused. They go to GOLD…WXYZ, which is no longer your wallet for earnings. Moving them to GABC…WXYZ is on hold while tipping is paused on Stellar testnet. Nothing is asked of your wallet until it resumes.'
    )
    expect(shown.action).toBeNull()
    expect(shown.fix?.label).toBe('Get help')
    // A pause the cached config had not seen yet: the refusal says it.
    for (const code of ['PAUSED', 'EnforcedPause'])
      expect(
        view(
          paused({ stage: 'accept', failed: false }),
          {
            status: 'failed',
            code,
            title: 'Stellar testnet would refuse this',
            detail: 'Nothing was signed.',
          },
          { run: 'accept' }
        ).notice
      ).toEqual({
        tone: 'info',
        title: 'Moving tips is on hold',
        text: 'Tipping is paused on Stellar testnet. Nothing was signed. Tips for this article stay paused.',
      })
  })

  it('says a sent step is checked, and a step not sent once, while tips stay paused', () => {
    const start = paused({ stage: 'start', lapsed: false })
    // Sent from here before the record has caught up: checking.
    const sent = view(start, { status: 'submitted' }, { run: 'propose' })
    expect(sent.words).toBe(
      'Checking the move from GOLD…WXYZ. This can take a minute.'
    )
    expect(sent.action).toBeNull()
    expect(view(paused({ stage: 'checking', step: 'accept' })).words).toBe(
      'Checking that tips go to GABC…WXYZ. This can take a minute.'
    )
    // A sent proposal the record has confirmed: the acceptance is next,
    // whatever this device's last result was.
    expect(
      view(
        paused({ stage: 'accept', failed: false }),
        { status: 'submitted' },
        {
          run: 'propose',
        }
      ).action
    ).toBe('accept')
    const declined = view(start, { status: 'cancelled' }, { run: 'propose' })
    expect(declined.notice).toEqual({
      tone: 'info',
      text: 'Nothing was signed. Tips for this article stay paused.',
    })
    expect(declined.action).toBe('move')
    const wrong = view(
      paused({ stage: 'accept', failed: false }),
      {
        status: 'failed',
        code: 'WRONG_ACCOUNT',
        title: 'Switch your wallet to GABC…WXYZ',
        detail:
          'Your receiving wallet must sign this. Your wallet is on GOLD…WXYZ. Nothing was signed.',
      },
      { run: 'accept' }
    )
    expect(wrong.notice).toEqual({
      tone: 'failure',
      title: 'Switch your wallet to GABC…WXYZ',
      text: 'Your receiving wallet must sign this. Your wallet is on GOLD…WXYZ. Nothing was signed. Tips for this article stay paused.',
    })
    expect(wrong.action).toBe('accept')
    expect(view(paused({ stage: 'failed' })).notice).toEqual({
      tone: 'failure',
      title: 'The move was not confirmed',
      text: 'Stellar testnet did not confirm the request, or the request ran out of time. Tips for this article stay paused.',
    })
    expect(
      view(paused({ stage: 'unfinished', step: 'accept', until: NOW + 60_000 }))
        .action
    ).toBe('accept')
  })
})
