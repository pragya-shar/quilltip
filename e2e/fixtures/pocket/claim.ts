/**
 * An emulated wallet and Stellar testnet for the writer's own wallet
 * withdrawal (`Tab.claim`) in the Pocket fixture: no network, no keys, no
 * secrets. The address picks the contract's answer:
 *
 *   ?claim=ready       (default) the contract holds what has arrived
 *   ?claim=zero        it holds nothing (collected elsewhere already)
 *   ?claim=paid-zero   it holds it at the review, and the claim pays
 *                      nothing (collected elsewhere meanwhile)
 *   ?claim=read-gap    what the claim paid cannot be read (the read hangs)
 *   ?claim=index-late  the earnings never read the claim back
 *   ?claim=fee-over    the network fee is above the amount (`?fee=` and
 *                      `?spendable=`, ../add-money/emulated, work here too)
 *   ?claim=no-answer   reading the contract never answers
 *   ?claim-connected   a wallet is already connected in the page (the
 *                      writer's; `=other`: another account)
 *
 * `window.__claim.next` steers the wallet's and the network's next answer:
 * approve (default), slow, decline, blocked, wrong-network, wrong-account,
 * locked, fail (refused before the network took it), poll-fail (sent, then
 * refused), expire (sent, never confirmed in time), hold (sent, and the
 * network's answer waits for `release()`). `serverOn()` turns Quilltip's
 * own withdrawal on. `log` counts the wallet's signatures and the sends of
 * this page; a send is also kept in localStorage, as the network would
 * keep it, so a reload during the send finds it.
 */
import {
  StepError,
  type PreparedRequest,
  type StepFailure,
  type WalletConnection,
  type WalletRow,
} from '../../../lib/addMoney/services'
import type { ClaimServices } from '../../../lib/pocket/claim'
import { withdrawalFee } from '../add-money/emulated'

const OTHER = 'GDEF' + 'X'.repeat(48) + 'QRST'
const SENT_KEY = 'pocket-fixture:claims'
const params = new URLSearchParams(location.search)
const mode = params.get('claim') ?? 'ready'

type Next =
  | 'approve'
  | 'slow'
  | 'decline'
  | 'blocked'
  | 'wrong-network'
  | 'wrong-account'
  | 'locked'
  | 'fail'
  | 'poll-fail'
  | 'expire'
  | 'hold'

export type SignIn = 'signed-in' | 'loading' | 'signed-out'

declare global {
  interface Window {
    __claim: {
      next: Next
      log: { signed: number; sent: number; prepared: number }
      release: () => void
      serverOn: () => void
      /** Another wallet is linked: the page belongs to another writer. */
      linkOther: () => void
      /** The page's own sign-in: with it checked or gone, no withdrawal is
       * read. */
      signIn: (auth: SignIn) => void
      /** Signed in, and the account's linked wallet not read yet. */
      walletUnread: (yes: boolean) => void
      /** Signed in, and Quilltip's own withdrawal not read yet. */
      statusUnread: (yes: boolean) => void
    }
  }
}

type Sent = { hash: string; paid: string }

/** A claim the network has taken in this browser: the contract holds
 * nothing more for the writer, so a server withdrawal finds it collected. */
export const claimTaken = () => sentHere().length > 0

function sentHere(): Sent[] {
  try {
    return JSON.parse(localStorage.getItem(SENT_KEY) ?? '[]') as Sent[]
  } catch {
    return []
  }
}

const WALLETS: WalletRow[] = [
  {
    id: 'albedo',
    name: 'Albedo',
    access: 'web',
    howToUse: 'Opens albedo.link in a new window',
  },
  {
    id: 'freighter',
    name: 'Freighter',
    access: 'installed',
    howToUse: 'Installed',
  },
]

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function claimFixture(input: {
  /** The writer's verified wallet. */
  address: string
  /** Stroops the contract holds for the writer. */
  amount: string
  /** The index applied a claim that paid `paid` stroops. */
  onIndexed: (paid: string) => void
  /** Quilltip's own withdrawal comes on. */
  serverOn: () => void
  linkOther?: () => void
  signIn?: (auth: SignIn) => void
  walletUnread?: (yes: boolean) => void
  statusUnread?: (yes: boolean) => void
}): ClaimServices {
  const { address, amount } = input
  let connection: WalletConnection | null = params.has('claim-connected')
    ? {
        address: params.get('claim-connected') === 'other' ? OTHER : address,
        walletId: 'albedo',
        walletName: 'Albedo',
      }
    : null
  let held: Array<() => void> = []
  let prepared = 0
  window.__claim = {
    next: 'approve',
    log: { signed: 0, sent: 0, prepared: 0 },
    release() {
      const waiting = held
      held = []
      waiting.forEach((go) => go())
    },
    serverOn: input.serverOn,
    linkOther: () => input.linkOther?.(),
    signIn: (auth) => input.signIn?.(auth),
    walletUnread: (yes) => input.walletUnread?.(yes),
    statusUnread: (yes) => input.statusUnread?.(yes),
  }
  const take = (): Next => {
    const next = window.__claim.next
    window.__claim.next = 'approve'
    return next
  }
  const walletFailure = (next: Next, wallet: string): StepFailure | null =>
    next === 'decline'
      ? { kind: 'cancelled' }
      : next === 'blocked'
        ? { kind: 'popup-blocked', wallet }
        : next === 'wrong-network'
          ? { kind: 'wrong-network', when: 'after', network: null }
          : next === 'locked'
            ? { kind: 'locked', wallet }
            : null
  const paidFor = () => (mode === 'paid-zero' ? '0' : amount)
  const index = (paid: string) => {
    if (mode === 'index-late' || paid === '0') return
    setTimeout(() => input.onIndexed(paid), 600)
  }
  // A claim sent before a reload: the network has it, and the index
  // applies it as it would.
  for (const sent of sentHere()) index(sent.paid)
  /** Network answers kept per hash: `poll` reads them. */
  const answers = new Map<string, 'SUCCESS' | 'FAILED' | 'TIMEOUT'>()

  return {
    async wallets() {
      await pause(100)
      return WALLETS
    },
    connection: () => connection,
    async connect(walletId) {
      await pause(300)
      const row = WALLETS.find((w) => w.id === walletId)!
      const next = window.__claim.next
      const failure = walletFailure(next, row.name)
      if (failure) {
        take()
        throw new StepError(failure)
      }
      if (next === 'wrong-account') take()
      connection = {
        address: next === 'wrong-account' ? OTHER : address,
        walletId,
        walletName: row.name,
      }
      return connection
    },
    async disconnect() {
      connection = null
    },
    async warm() {},
    async prepareClaim(owner) {
      prepared += 1
      window.__claim.log.prepared = prepared
      if (mode === 'no-answer') await new Promise(() => {})
      await pause(300)
      // A claim the network has: the contract holds nothing more.
      if (mode === 'zero' || owner !== address || sentHere().length > 0)
        return { amount: '0', prepared: null }
      const fee = withdrawalFee(
        mode === 'fee-over' ? (BigInt(amount) + BigInt(1)).toString() : '105354'
      )
      return {
        amount,
        prepared: {
          requestId: `claim-${prepared}`,
          call: 'claim',
          contractId: 'CTAB' + 'X'.repeat(52),
          amount: '0',
          key: null,
          clock: { sequence: 1_000_000, closedAt: Date.now() },
          fee,
          maxTime: Math.floor(Date.now() / 1000) + 300,
          ledgerOffset: 0,
          payload: {
            kind: 'tx',
            xdr: `claim:${prepared}`,
            hash: `hash-claim-${prepared}`,
          },
        } satisfies PreparedRequest,
      }
    },
    async approve(request, signer) {
      const next = window.__claim.next
      await pause(next === 'slow' ? 3000 : 400)
      const failure = walletFailure(next, connection?.walletName ?? 'Wallet')
      if (failure) {
        take()
        throw new StepError(failure)
      }
      if (next === 'slow') take()
      if (!connection || connection.address !== signer)
        throw new StepError({
          kind: 'wrong-account',
          expected: signer,
          actual: connection?.address ?? null,
        })
      window.__claim.log.signed += 1
      const xdr = request.payload.kind === 'tx' ? request.payload.xdr : ''
      return { requestId: request.requestId, kind: 'tx', signedXdr: xdr }
    },
    async submit(signed, request) {
      const next = take()
      if (next === 'fail') throw new StepError({ kind: 'failed' })
      const hash = request.payload.kind === 'tx' ? request.payload.hash : ''
      window.__claim.log.sent += 1
      if (next === 'poll-fail') {
        answers.set(hash, 'FAILED')
        return hash
      }
      if (next === 'expire') {
        answers.set(hash, 'TIMEOUT')
        return hash
      }
      // The network has it from here: kept as the network would keep it.
      const paid = paidFor()
      localStorage.setItem(
        SENT_KEY,
        JSON.stringify([...sentHere(), { hash, paid }])
      )
      if (next === 'hold') await new Promise<void>((go) => held.push(go))
      answers.set(hash, 'SUCCESS')
      return hash
    },
    async poll(hash) {
      await pause(500)
      const answer =
        answers.get(hash) ??
        (sentHere().some((s) => s.hash === hash) ? 'SUCCESS' : 'TIMEOUT')
      if (answer === 'SUCCESS') {
        const sent = sentHere().find((s) => s.hash === hash)
        // Applied once per page: a claim sent before a reload is applied
        // at load.
        if (answers.has(hash)) index(sent?.paid ?? paidFor())
      }
      return answer
    },
    async paid(hash) {
      if (mode === 'read-gap') return new Promise<string | null>(() => {})
      return sentHere().find((s) => s.hash === hash)?.paid ?? null
    },
    drop() {},
    now: () => Date.now(),
  }
}
