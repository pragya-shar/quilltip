/**
 * A reader with a passkey and no balance yet, whose account did not open or
 * whose first gift never came: the server's session turned into the balance
 * view by the money layer, and the server's answer to the press that asks for
 * the account again. With `?scenario=none` or a writer's scenario:
 *
 *   ?account=    soon, trying, ended, waits (for a saved first tip): how
 *                the account that did not open stands; opening: its first
 *                try goes on; open: it is open
 *   ?gift-sent   practice money was sent to it
 *   ?first       a first tip can start
 *   ?ask-opening=ok (default: an attempt starts, `soon`), refused (none
 *                does), none (no answer came), slow (no answer until
 *                `answerOpening()`)
 *
 * `accountSays({ account, sent, first })` is the server's next word;
 * `openingAsks()` counts the presses the server heard. The profile says
 * "passkey account" only once the account is open, as the server does.
 */
import { useMemo, useSyncExternalStore } from 'react'
import type { AddMoneyServices } from '../../../lib/addMoney/services'
import { balanceViewOf, type SessionRead } from '../../../lib/payments/views'
import type { OpenAgain } from '../../../lib/pocket/openAgain'
import type { BalanceView } from '../../../lib/pocket/types'
import { firstTipState } from '../../../shell/firstTipState'
import { practiceSession } from './practiceSessions'

type Session = NonNullable<SessionRead>
type Opening = Session['practice']['opening']

/** The session of a reader with no balance. No address: not open. */
export function noBalanceSession(
  now: number,
  practice: Partial<Session['practice']>,
  address: string | null = null
): Session {
  const s = practiceSession(now)
  return {
    ...s,
    status: 'none',
    tokens: [],
    pendingCents: 0,
    accountAddress: address,
    wallet: address ? s.wallet : null,
    limits: null,
    devices: [],
    onChain: false,
    practice: {
      ...s.practice,
      started: false,
      grantWaiting: false,
      ...practice,
    },
  } as Session
}

export function noBalanceView(
  now: number,
  practice: Partial<Session['practice']>,
  address: string | null = null
): BalanceView {
  return balanceViewOf({
    authLoading: false,
    signedIn: true,
    session: noBalanceSession(now, practice, address),
    outbox: [],
    device: 'needs-setup',
    online: true,
    now,
  })
}

/** The add-money services for such a reader: no balance and no address, so
 * no quick tips to set up or turn off. */
export const withNoBalance = (
  services: AddMoneyServices
): AddMoneyServices => ({
  ...services,
  useReading() {
    const reading = services.useReading()
    return useMemo(
      () =>
        reading && {
          ...reading,
          status: 'none' as const,
          address: null,
          keys: [],
        },
      [reading]
    )
  },
})

type Said = { account: string; sent: boolean; first: boolean }

export function accountOpeningFixture(params: URLSearchParams, now: number) {
  const account = params.get('account')
  if (!account) return null
  firstTipState.setEnabled(true)
  const viewOf = ({ account, sent, first }: Said) =>
    noBalanceView(
      now,
      {
        started: sent,
        ...(first ? { first: 'pass-1' } : {}),
        ...(account === 'open' || account === 'opening'
          ? {}
          : { opening: account as Opening }),
      },
      account === 'open' ? 'CREADER' : null
    )
  let said: Said = {
    account,
    sent: params.has('gift-sent'),
    first: params.has('first'),
  }
  let view = viewOf(said)
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }
  const says = (next: Partial<Said>) => {
    said = { ...said, ...next }
    view = viewOf(said)
    listeners.forEach((listener) => listener())
  }
  const answer = params.get('ask-opening') ?? 'ok'
  let asks = 0
  let held: (() => void) | null = null
  const ask: OpenAgain = async () => {
    asks += 1
    if (answer === 'slow') await new Promise<void>((done) => (held = done))
    else await new Promise((done) => setTimeout(done, 150))
    if (answer === 'none') throw new Error('No answer')
    if (answer === 'refused') return false
    says({ account: 'soon' })
    return true
  }
  Object.assign(window, {
    accountSays: says,
    openingAsks: () => asks,
    answerOpening: () => held?.(),
  })
  return {
    useBalance: () => useSyncExternalStore(subscribe, () => view),
    usePasskeyAccount: () =>
      useSyncExternalStore(subscribe, () => said.account === 'open'),
    ask,
  }
}
