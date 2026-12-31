'use client'

/**
 * The live services of Add money, quick tips and turn off: the server for
 * the balance and the prepare steps, Stellar testnet RPC for the wallet's
 * funds, the contract's limits, building, simulating, sending and polling,
 * the browser's key store for this device's approval, and the wallet.
 * Loaded with the sheet (`import()`), never in a first load.
 *
 * Every request is built and simulated with the linked address as its
 * source before the wallet is asked, so its fee is shown first and refused
 * above a ceiling; the wallet signs exactly that envelope, and a signed
 * envelope whose hash differs is never sent.
 *
 * Standing rule: the wallet is asked to sign only, and this page alone
 * sends. A wallet path that signs and sends in one call needs the check
 * for a withdrawal awaited before its prompt, for every call that adds
 * money. Held by scripts/add-money/live-services.test.ts and
 * scripts/wallet/wallet-adapter.test.ts.
 *
 * The network, the wallet and the key store come in through `LiveDeps`, so
 * a test can stand in for each at this seam.
 */
import { useEffect, useMemo, useState } from 'react'
import type { ConvexReactClient } from 'convex/react'
import {
  TransactionBuilder,
  rpc,
  scValToNative,
  type Transaction,
} from '@stellar/stellar-sdk'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { atTime } from '@/lib/scheduling/atTime'
import { useSeenMinute } from '@/lib/scheduling/useSeenMinute'
import { bytesToHex } from '@/lib/stellar/bytes'
import {
  FeeOverMaximum,
  MAX_ENVELOPE_FEE,
  assembleEnvelope,
} from '@/lib/stellar/envelope'
import { v2Config, type V2ClientConfig } from '@/lib/stellar/v2/config'
import { buildCall, pollTransaction, readFee } from '@/lib/stellar/v2/tx'
import { wallet as walletKit } from '@/lib/stellar/v2/wallet-kit'
import { isWalletError, WalletError } from '@/lib/stellar/v2/wallet-errors'
import {
  proveWalletOwnership,
  ownershipErrorMessage,
  WalletOwnershipError,
} from '@/lib/stellar/v2/wallet-ownership'
import { isTabClientError, type SessionKeyStore } from '@/lib/stellar/v2/tab'
import { noteSeenKeyIds, seenKeyIds } from '@/lib/tab-ui/device-memory'
import { deviceKeyView, keyPlan, localKeyIds } from '@/lib/tab-ui/key-plan'
import { convexErrorCode } from '@/lib/tab-ui/tip-flow'
import { tabTipsStopAt } from '@/lib/payments/tab-state'
import {
  readTabLimits,
  readWalletFunds,
  tabContractCall,
} from '@/lib/tab-ui/tab-calls'
import type { TabCall } from '@/lib/tab-ui/types'
import { OPERATION_TTL_SECONDS } from '@/lib/tab-ui/operation-flow'
import {
  depositWithdrawalRefusal,
  readDepositWithdrawal,
} from '@/lib/tab-ui/depositWithdrawal'
import {
  StepError,
  type AddMoneyServices,
  type ChainFacts,
  type DeviceCause,
  type LedgerClock,
  type Operation,
  type PreparedRequest,
  type Reading,
  type SentRequest,
  type WalletRow,
  addsMoney,
} from '../services'
import type { DeviceKind } from '../plan'
import { stepFailureFromWallet } from '../walletFailure'
import { readApproval } from './approval'
import { FEE_CEILING_STROOPS } from '../fee'
import {
  NoCrossTabLocksError,
  deviceKeyFor,
  deviceKeyStore,
} from '../deviceKey'
import { readingFromSession } from '../operation'
import { retiredKeyIds } from '../forgetKeys'
import { keysThatCount, sentKeyRequests } from '../keyRequests'
import {
  browserReservationDeps,
  keysNotToReuse,
  openKeySetup,
  requestFailed,
  scopeKeysBound,
  setupHeldUntil,
  type KeySetup,
  type ScopeRefusal,
  type SendAnswer,
} from '../keyReservation'
import { ReaderChanged } from '../requestReader'
import { retireAfterBind } from '../retire'
import type { LockManagerLike } from '@/lib/browser/crossTabLock'
import { refusalWords } from '../refusals'
import {
  NOT_UNLOCKED,
  NOT_WAITING_ANY_MORE,
  withdrawRefusalWords,
} from '@/lib/pocket/balanceWithdraw'
import { within } from '@/lib/pocket/askNetwork'
import {
  ALREADY_STARTED,
  startRefusal,
  startRefusalWords,
} from '@/lib/pocket/startWithdrawal'
import { contractErrorCode } from '@/lib/stellar/v2/errors'
import { noKeyHere, WITHDRAWAL_UNCHECKED, WITHDRAWAL_UNDER_WAY } from '../words'

/** Ledgers close about every 5 seconds. */
const LEDGER_MS = 5_000

type SiteConfig = V2ClientConfig & { tabContractId: string }

/**
 * `TabError::WithdrawPending`: the Tab contract's refusal of a start while a
 * withdrawal's wait is under way.
 */
export const WITHDRAW_PENDING = 40

/**
 * `TabError::NoWithdrawPending`: the Tab contract's refusal of a withdrawal
 * when none is waiting, as it was finished or a deposit cancelled it.
 */
export const NO_WITHDRAW_PENDING = 42

/**
 * A simulation the network would refuse, with the contract's error code when
 * the simulation named one.
 */
export class SimulationRefused extends StepError {
  readonly contractCode: number | null
  constructor(errorText: string) {
    super({
      kind: 'refused',
      message: 'Stellar testnet would refuse this request.',
    })
    this.contractCode = contractErrorCode(errorText)
  }
}

/** The press-time check itself failed, or had no answer in time: as a
 * wait that could not be read. */
const WITHDRAWAL_CHECK_FAILED = {
  reason: 'unavailable',
  message: WITHDRAWAL_UNCHECKED,
} as const

/**
 * How long a signed request waits for the press-time check once the
 * wallet has answered. The check bounds its own read; this bound holds
 * whatever the check does. With no answer in this time nothing is sent.
 */
export const WITHDRAWAL_CHECK_WAIT_MS = 10_000

/** Why the press-time check stops a request that adds money. */
type WithdrawalStop = {
  reason: 'changed' | 'unavailable'
  message: string
}

/** A built call, ready for `tabContractCall`'s envelope. */
type ContractCall = ReturnType<typeof tabContractCall>

/** What the live services reach beyond the Quilltip server. */
export type LiveDeps = {
  config(): SiteConfig
  /** The latest ledger and when it closed. */
  clock(c: SiteConfig): Promise<LedgerClock>
  /**
   * Builds, simulates and assembles the call with its source: the unsigned
   * envelope, its hash and its fee. A simulation the network would refuse
   * throws a `StepError`.
   */
  assemble(
    call: ContractCall,
    c: SiteConfig
  ): Promise<{
    xdr: string
    hash: string
    fee: string
    /** The ledger the envelope was simulated at. */
    simulationLedger: number
  }>
  /**
   * The withdrawal wait the network shows for the reader, read at or after
   * `simulationLedger` (lib/tab-ui/depositWithdrawal): the envelope's
   * source and sequence are fixed by then.
   */
  withdrawalWait(
    reader: string,
    simulationLedger: number,
    c: SiteConfig
  ): ReturnType<typeof readDepositWithdrawal>
  /** What the network shows of one approval, at `since` or later; or null
   * when it is not known. It never rejects. */
  approval(
    reader: string,
    keyId: number,
    since: number,
    c: SiteConfig
  ): ReturnType<typeof readApproval>
  /**
   * That read again at the press, against the wait the reader agreed to
   * cancel (null: none): null when it is exactly that one.
   */
  withdrawalRefusal(
    reader: string,
    input: { simulationLedger: number; cancelUnlockLedger: number | null },
    c: SiteConfig
  ): ReturnType<typeof depositWithdrawalRefusal>
  /** The hash and the source account of a signed envelope. */
  parse(signedXdr: string, c: SiteConfig): { hash: string; source: string }
  send(
    signedXdr: string,
    c: SiteConfig
  ): Promise<{ status: string; hash?: string; latestLedger?: number }>
  poll(
    hash: string,
    maxTime: number,
    signal: AbortSignal,
    c: SiteConfig
  ): Promise<'SUCCESS' | 'FAILED' | 'TIMEOUT'>
  /** The return value of a confirmed transaction, as a native value, or
   * null when it has none or is not confirmed. */
  returned(hash: string, c: SiteConfig): Promise<unknown>
  /** Whether a transaction ran, and went through (`paid`), with its ledger;
   * or, when the network has no such transaction, its newest ledger and
   * when that closed (ms). */
  lookUp(
    hash: string,
    c: SiteConfig
  ): Promise<{ ran: boolean; paid: boolean; ledger: number; closedAt: number }>
  facts(address: string, c: SiteConfig): Promise<ChainFacts>
  /** What `address` holds to pay a network fee from; it never rejects. */
  walletFunds(address: string, c: SiteConfig): Promise<WalletRead>
  wallet: typeof walletKit
  keys(): SessionKeyStore
  /** Where the per-reader notes are kept (sent requests, retired keys). */
  storage(): Storage | null
  /**
   * The locks every page of this site shares, or null: without them a key
   * cannot be reserved across pages, so this browser adds money only.
   */
  locks(): LockManagerLike | null
  /** Ends a wait for the reader's lock: another page froze inside it. */
  lockWait(): AbortSignal
  now(): number
  /** Waits before a send is tried again. */
  wait(ms: number): Promise<void>
}

/** What a wallet can spend after its reserve, in stroops; or the network
 * answered that it has no such account; or null: it was not read. */
export type WalletRead = { spendable: string } | 'no-account' | null

let server: rpc.Server | null = null
function rpcServer(config: V2ClientConfig): rpc.Server {
  server ??= new rpc.Server(config.rpcUrl, { allowHttp: config.allowHttp })
  return server
}

async function readFunds(address: string, c: SiteConfig): Promise<WalletRead> {
  try {
    const funds = await readWalletFunds(rpcServer(c), address)
    return funds ? { spendable: funds.spendable } : 'no-account'
  } catch {
    return null
  }
}

function siteConfig(): SiteConfig {
  const c = v2Config()
  if (!c.tabContractId)
    throw new StepError({
      kind: 'refused',
      message: 'Adding money is not available on this site yet.',
    })
  return c as SiteConfig
}

function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/** The real network, wallet and key store. */
export function liveDeps(): LiveDeps {
  return {
    config: siteConfig,
    async clock(c) {
      const latest = await rpcServer(c).getLatestLedger()
      const closedAt = Number(latest.closeTime) * 1000
      return {
        sequence: latest.sequence,
        closedAt:
          Number.isFinite(closedAt) && closedAt > 0 ? closedAt : Date.now(),
      }
    },
    async assemble(call, c) {
      const rpcs = rpcServer(c)
      const built = await buildCall(rpcs, call)
      const simulation = await rpcs.simulateTransaction(built)
      if (rpc.Api.isSimulationError(simulation))
        throw new SimulationRefused(simulation.error)
      const prepared = assembleEnvelope(built, simulation)
      return {
        xdr: prepared.toXDR(),
        hash: bytesToHex(prepared.hash()),
        fee: prepared.fee,
        simulationLedger: simulation.latestLedger,
      }
    },
    withdrawalWait: (reader, simulationLedger, c) =>
      readDepositWithdrawal(rpcServer(c), {
        tabContractId: c.tabContractId,
        networkPassphrase: c.passphrase,
        reader,
        simulationLedger,
      }),
    approval: (reader, keyId, since, c) =>
      readApproval(rpcServer(c), {
        tabContractId: c.tabContractId,
        networkPassphrase: c.passphrase,
        reader,
        keyId,
        since,
      }),
    withdrawalRefusal: (reader, input, c) =>
      depositWithdrawalRefusal(rpcServer(c), {
        tabContractId: c.tabContractId,
        networkPassphrase: c.passphrase,
        reader,
        ...input,
      }),
    parse(signedXdr, c) {
      const tx = TransactionBuilder.fromXDR(
        signedXdr,
        c.passphrase
      ) as Transaction
      return { hash: bytesToHex(tx.hash()), source: tx.source }
    },
    async send(signedXdr, c) {
      const tx = TransactionBuilder.fromXDR(signedXdr, c.passphrase)
      const result = await rpcServer(c).sendTransaction(tx)
      return {
        status: result.status,
        hash: result.hash,
        latestLedger: result.latestLedger,
      }
    },
    poll(hash, maxTime, signal, c) {
      return pollTransaction({ server: rpcServer(c) }, hash, maxTime, signal)
    },
    async returned(hash, c) {
      const res = await rpcServer(c).getTransaction(hash)
      if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) return null
      return res.returnValue ? scValToNative(res.returnValue) : null
    },
    async lookUp(hash, c) {
      const res = await rpcServer(c).getTransaction(hash)
      const ran = res.status !== rpc.Api.GetTransactionStatus.NOT_FOUND
      return {
        ran,
        paid: res.status === rpc.Api.GetTransactionStatus.SUCCESS,
        ledger: ran ? res.ledger : res.latestLedger,
        closedAt: Number(res.latestLedgerCloseTime) * 1000,
      }
    },
    async facts(address, c) {
      const [funds, limits] = await Promise.all([
        readFunds(address, c),
        readTabLimits(rpcServer(c), {
          tabContractId: c.tabContractId,
          networkPassphrase: c.passphrase,
        }).catch(() => null),
      ])
      return {
        // An account that does not exist yet can spend nothing.
        spendable: funds === 'no-account' ? '0' : (funds?.spendable ?? null),
        limits,
      }
    },
    walletFunds: readFunds,
    wallet: walletKit,
    keys: deviceKeyStore,
    storage: safeLocalStorage,
    // The same locks and bounded wait as every path that sends a key.
    locks: browserReservationDeps().locks,
    lockWait: () => browserReservationDeps().lockWait(),
    now: () => Date.now(),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  }
}

function siteOf(url: string | undefined): string {
  try {
    return url ? new URL(url).host : ''
  } catch {
    return ''
  }
}

function howToUse(access: WalletRow['access'], url?: string): string {
  if (access === 'web') return `Opens ${siteOf(url)} in a new window`
  if (access === 'mobile') return 'Opens a wallet app on your phone'
  if (access === 'not-installed') return 'Browser extension'
  if (access === 'installed') return 'Installed'
  return 'Cannot be used on this page'
}

/**
 * A wallet, server or network error as a step failure. A server refusal is
 * told in the reader's words, never in the server's own: Add money's by
 * default, or `words` (the withdrawal's own).
 */
export function asStep(
  error: unknown,
  address?: string,
  words: (code: string) => string = refusalWords
): StepError {
  if (error instanceof StepError) return error
  if (isWalletError(error))
    return new StepError(stepFailureFromWallet(error, address))
  if (error instanceof WalletOwnershipError)
    return new StepError({
      kind: 'refused',
      message: ownershipErrorMessage(error.reason).detail,
    })
  const refusal = convexErrorCode(error)
  if (refusal)
    return new StepError({
      kind: 'refused',
      message: words(refusal.code),
    })
  if (typeof navigator !== 'undefined' && navigator.onLine === false)
    return new StepError({ kind: 'offline' })
  return new StepError({
    kind: 'refused',
    message: 'Quilltip could not reach Stellar testnet.',
    unreached: true,
  })
}

/** What each request may cost: see `assembleWithFee`. */
const FEE_LIMIT: Record<Operation['kind'], FeeLimit> = {
  add: 'ceiling',
  'quick-tips': 'ceiling',
  'turn-off': 'ceiling',
  withdraw: 'any',
  'withdraw-start': 'any',
}

export type FeeLimit = 'ceiling' | 'any'

/** How long the read of what the wallet holds may take: past it, a
 * withdrawal goes on without it. */
export const FUNDS_READ_MS = 5_000

/**
 * Builds the envelope and checks its fee, before any review. A fee that is
 * not a whole number of stroops always stops: it is never read as a small
 * one. `ceiling` stops above `FEE_CEILING_STROOPS`. `any` is for a request
 * that takes the reader's own money out: it goes on at any fee, because the
 * review says the fee and the reader decides; only a fee the wallet cannot
 * pay stops it, here and not after the reader approved it. A fee that no
 * transaction can carry stops both, and is told as a fee: the network was
 * reached, and test XLM in the wallet would not help.
 *
 * An envelope cannot be built for an account the network does not have. The
 * SDK says "Account not found" for a read that failed too, so only the
 * network's own answer (`walletFunds`) tells a reader that.
 */
export async function assembleWithFee(
  deps: Pick<LiveDeps, 'assemble' | 'walletFunds'>,
  call: Parameters<LiveDeps['assemble']>[0],
  c: SiteConfig,
  limit: FeeLimit
): ReturnType<LiveDeps['assemble']> {
  const reading: Promise<WalletRead> =
    limit === 'any'
      ? within(deps.walletFunds(call.source, c), FUNDS_READ_MS, null)
      : Promise.resolve(null)
  const most = limit === 'ceiling' ? FEE_CEILING_STROOPS : MAX_ENVELOPE_FEE
  const tooHigh = (fee: bigint) =>
    new StepError({
      kind: 'fee-too-high',
      feeStroops: fee.toString(),
      ceilingStroops: most.toString(),
    })
  const built = await deps.assemble(call, c).catch(async (error: unknown) => {
    if (error instanceof FeeOverMaximum) throw tooHigh(error.fee)
    if ((await reading) === 'no-account')
      throw new StepError({ kind: 'no-account' })
    throw error
  })
  const fee = readFee(built.fee)
  if (fee === null) throw new StepError({ kind: 'fee-unread' })
  if (fee > most) throw tooHigh(fee)
  // The network takes the whole fee from what the account can spend. When
  // that was not read in time, the request goes on and the wallet decides.
  const funds = await reading
  if (funds && funds !== 'no-account' && BigInt(funds.spendable) < fee)
    throw new StepError({
      kind: 'fee-short',
      feeStroops: built.fee,
      spendable: funds.spendable,
    })
  return built
}

type ServerKey = {
  keyId: number
  publicKey: string | null
  validUntilLedger: number
  revoked: boolean
}

type DeviceRead = {
  kind: DeviceKind
  keyId: number | null
  here: number[]
  /** Why no key can be kept, with `storage-unavailable`. */
  cause?: DeviceCause
}

/**
 * This device's quick-tips state from the server's list and this browser's
 * keys. A key prepared for a review that was never sent counts as nothing;
 * a key whose request was sent and may still be confirmed reads `pending`
 * (confirming). Once a sent key is bound, the older keys are retired here
 * too, so closing the sheet while the network confirms skips nothing.
 */
/** Why this browser keeps no key, for the reading: the device read's own
 * cause (no locks, or no storage). */
export function deviceCauseOf(
  device: Reading['device'],
  read: Pick<DeviceRead, 'cause'>
): Pick<Reading, 'deviceCause'> {
  return device === 'storage-unavailable'
    ? { deviceCause: read.cause ?? 'no-storage' }
    : {}
}

export async function readDevice(
  deps: LiveDeps,
  stop: (keyId: number) => Promise<unknown>,
  input: {
    address: string
    serverKeys: ServerKey[]
    ledger: LedgerClock | null
  }
): Promise<DeviceRead> {
  const tab = deps.config().tabContractId
  // Without locks no page can reserve a key: money only.
  if (!deps.locks())
    return {
      kind: 'storage-unavailable',
      keyId: null,
      here: [],
      cause: 'no-lock',
    }
  const { address, serverKeys, ledger } = input
  const scope = { tabContractId: tab, readerAddress: address }
  const store = deps.keys()
  await store.bindKeyIds(
    scope,
    serverKeys.map((k) => ({ keyId: k.keyId, publicKey: k.publicKey }))
  )
  // A key bound now needs no hold: its note guards it until it is cleared.
  scopeKeysBound(tab, address, await boundKeys(deps, scope))
  const now = deps.now()
  await retireAfterBind({
    scope,
    store,
    stop,
    now,
    storage: deps.storage(),
  })
  const held = keysThatCount(
    (await store.list(scope)).map((k) => k.info),
    sentKeyRequests(tab, address, deps.storage()),
    now
  )
  noteSeenKeyIds(tab, address, localKeyIds(held))
  const current = ledger
    ? ledger.sequence +
      Math.max(0, Math.floor((now - ledger.closedAt) / LEDGER_MS))
    : null
  const view = deviceKeyView({
    serverKeys,
    localKeys: held,
    currentLedger: current,
    seenKeyIds: seenKeyIds(tab, address),
  })
  return {
    kind: view.kind,
    keyId: view.kind === 'ready' ? view.keyId : null,
    // Held here, or held here before and turned off since.
    here: [
      ...localKeyIds(held),
      ...seenKeyIds(tab, address).filter((id) =>
        serverKeys.some((k) => k.keyId === id && k.revoked)
      ),
    ],
  }
}

/** The device's quick-tips state, as the money layer's signer reads it. */
function useDevice(
  deps: LiveDeps,
  convex: ConvexReactClient,
  address: string | null,
  serverKeys: ServerKey[] | undefined,
  ledger: LedgerClock | null
): Omit<DeviceRead, 'kind'> & { kind: DeviceKind | null } {
  const [state, setState] = useState<(DeviceRead & { key: string }) | null>(
    null
  )
  const signature = `${address}|${(serverKeys ?? [])
    .map((k) => `${k.keyId}:${k.publicKey}:${k.revoked}:${k.validUntilLedger}`)
    .join(',')}|${ledger?.sequence ?? 'none'}`
  // Read again each minute too, by this page's own clock while it is seen,
  // and once when it is seen again: storage a browser refused once may
  // answer again, a sent key may have run out of time, and an older key
  // whose stop failed is tried again. It is not part of the signature, so
  // the last state stands until the new one is read.
  const minute = useSeenMinute()
  useEffect(() => {
    if (!address || !serverKeys) return
    let alive = true
    try {
      deps.config()
    } catch {
      return
    }
    readDevice(
      deps,
      (keyId) =>
        convex.mutation(api.tabs.prepareRevokeKey, {
          keyId,
          readerAddress: address,
        }),
      { address, serverKeys, ledger }
    )
      .then((device) => alive && setState({ key: signature, ...device }))
      .catch(
        () =>
          alive &&
          setState({
            key: signature,
            kind: 'storage-unavailable',
            keyId: null,
            here: [],
            cause: 'no-storage',
          })
      )
    return () => {
      alive = false
    }
  }, [signature, minute]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!state || state.key !== signature)
    return { kind: null, keyId: null, here: state?.here ?? [] }
  return state
}

/**
 * The time, read again at the next of `times`, so a figure past its age
 * goes. `times` are the moments a figure changes; the next one counts from
 * the last time read, so one that passes before the timer is set, or while
 * something else draws the page, is still read.
 */
function useNowAfter(times: (now: number) => number[]): number {
  const [now, setNow] = useState(() => Date.now())
  const ahead = times(now).filter((at) => Number.isFinite(at) && at > now)
  const next = ahead.length > 0 ? Math.min(...ahead) : null
  useEffect(() => {
    if (next === null) return
    return atTime(
      next,
      () => Date.now(),
      () => setNow(Date.now())
    )
  }, [next])
  return now
}

function useLiveReading(
  deps: LiveDeps,
  convex: ConvexReactClient
): Reading | undefined {
  const session = useSteadyQuery(api.balance.session, {}, { lasting: 'throw' })
  const tab = useSteadyQuery(api.tabs.getMyTab, {}, { lasting: 'throw' })
  // Whether the sponsor can pay for a first tip changes; a kept answer must
  // not stand once every ask has failed.
  const passkey = useSteadyQuery(
    api.sponsorStore.passkeyTipAvailable,
    {},
    { lasting: 'throw', callerIndependent: true }
  )
  const address = session?.wallet?.address ?? null
  const ledger = session?.ledger ?? null
  const serverKeys = tab === undefined ? undefined : (tab?.keys ?? [])
  const device = useDevice(deps, convex, address, serverKeys, ledger)
  const quote = session?.prices.find((p) => p.token === 'xlm') ?? null
  // The price converts nothing past the age a tip's price may have, and no
  // top-up is accepted once the Tab state is too old (`tabTipsStopAt`):
  // wake at the next of the two still ahead. A price still counts at its
  // full age, so it goes 1 ms later.
  const now = useNowAfter((from) => [
    quote && session ? quote.at + session.priceMaxAgeMs + 1 : Infinity,
    session ? tabTipsStopAt(session.settlement, from) : Infinity,
  ])
  return useMemo(() => {
    if (session === undefined || tab === undefined) return undefined
    if (session === null)
      return {
        userId: null,
        address: null,
        status: 'none',
        confirmed: '0',
        available: '0',
        priceUsd: null,
        priceAt: null,
        accepting: false,
        keys: [],
        device: null,
        deviceKeyId: null,
        ledger: null,
      }
    let retired: number[] = []
    try {
      retired = address
        ? retiredKeyIds(deps.config().tabContractId, address, deps.storage())
        : []
    } catch {
      retired = []
    }
    const reading = readingFromSession(
      session,
      {
        address,
        keys: (tab?.keys ?? []).map((k) => ({
          keyId: k.keyId,
          publicKey: k.publicKey,
          validUntilLedger: k.validUntilLedger,
          revoked: k.revoked,
          spendLimit: k.spendLimit,
          acceptedTotal: k.acceptedTotal,
          here: device.here.includes(k.keyId),
          retired: retired.includes(k.keyId),
        })),
        device: device.kind,
        deviceKeyId: device.keyId,
      },
      Math.max(now, Date.now())
    )
    return {
      ...reading,
      ...deviceCauseOf(reading.device, device),
      passkeyTipAvailable: passkey === true,
    }
  }, [session, tab, address, device, passkey, now, deps])
}

export { readerKeysLock, setupLock } from '../keyReservation'

/** Another page of this browser sent, or is sending, a device key. No Try
 * again: a new key now would be a second approval. */
const IN_PROGRESS =
  'Quick tips are being set up in another Quilltip tab. Finish there, or close that tab.'
/** The locks were not had this time; trying again may work. */
const BUSY = 'Another Quilltip tab is busy with quick tips.'
/** A request of this reader's may still register its key. */
const CONFIRMING =
  'An earlier request for quick tips on this device is still being confirmed.'
/** Another request of this page is setting up quick tips. */
const THIS_PAGE =
  'Quick tips are already being set up on this page. Finish that first.'
/** The wallet's approval came back after the request's time bound (the
 * setup ended at its deadline, or another page took it over after it):
 * nothing was sent, as the failure view says, and a new request may be. */
const TOO_LATE =
  'The approval came back too late. Try again and approve within a few minutes.'
/** The note could not be saved: nothing was sent, as the failure view says.
 * Trying again may work; a second failure reads as a browser that cannot
 * save (`noKeyHere`). */
const NOT_NOTED = 'This browser could not save what quick tips need.'

/** `cause`, for `cannot-keep`: no Web Locks, or no storage here. `joined`:
 * the attempt joined another one of this page. */
function refusal(
  result: ScopeRefusal | Exclude<SendAnswer, 'sent'>,
  cause: 'no-lock' | 'no-storage' = 'no-lock',
  joined = false
): StepError {
  // Trying again may work: a lock not had, a request that ran out of time
  // before it was sent, a note that could not be written.
  if (result === 'busy')
    return new StepError({
      kind: 'refused',
      message: BUSY,
      otherRequest: true,
    })
  if (result === 'ended')
    return new StepError({ kind: 'refused', message: TOO_LATE })
  if (result === 'not-noted')
    return new StepError({ kind: 'refused', message: NOT_NOTED })
  if (result === 'cannot-keep')
    return new StepError({
      kind: 'refused',
      message: noKeyHere(cause),
      retry: false,
    })
  // The other request, wherever it was made, may still go through.
  return new StepError({
    kind: 'refused',
    message:
      result === 'confirming'
        ? CONFIRMING
        : joined || result === 'this-page'
          ? THIS_PAGE
          : IN_PROGRESS,
    retry: false,
    otherRequest: true,
  })
}

/** This browser's keys for the reader that are bound to an id. */
async function boundKeys(
  deps: LiveDeps,
  scope: { tabContractId: string; readerAddress: string }
): Promise<Set<string>> {
  const held = await deps.keys().list(scope)
  return new Set(
    held
      .filter((k) => k.info.keyIds.length > 0)
      .map((k) => k.info.publicKey.toLowerCase())
  )
}

/** The Tab call for an operation, with the server's prepare. */
async function prepareOnServer(
  deps: LiveDeps,
  convex: ConvexReactClient,
  op: Operation,
  address: string,
  c: SiteConfig
): Promise<{
  call: TabCall
  key: PreparedRequest['key']
  amount: string
  context: {
    networkPassphrase: string
    tabContractId: string
    readerAddress: string
  }
  clock: LedgerClock
}> {
  const scope = { tabContractId: c.tabContractId, readerAddress: address }
  const makesKey =
    op.kind !== 'turn-off' &&
    op.kind !== 'withdraw' &&
    op.kind !== 'withdraw-start' &&
    !(op.kind === 'add' && !op.withQuickTips)
  // No key is made where none can be reserved across pages, and nothing is
  // read for it.
  if (makesKey && !deps.locks()) throw refusal('cannot-keep')
  if (makesKey && !deps.storage()) throw refusal('cannot-keep', 'no-storage')
  const clock = await deps.clock(c)
  if (op.kind === 'turn-off') {
    // Nothing is asked of the server here: turning off starts on the
    // reader's press (`stopKey`). The envelope names this site's own
    // contract and network.
    return {
      call: { method: 'revoke_key', keyId: op.keyId },
      key: null,
      amount: '0',
      context: {
        networkPassphrase: c.passphrase,
        tabContractId: c.tabContractId,
        readerAddress: address,
      },
      clock,
    }
  }
  if (op.kind === 'withdraw') {
    // The server refuses a balance that is not closing. The unlock is the
    // contract's own check (and the simulation's): the server's ledger
    // estimate refuses early here, before the wallet is asked.
    const context = await convex.mutation(api.tabs.prepareWithdraw, {})
    if (
      context.withdrawUnlockLedger === null ||
      context.currentLedger < context.withdrawUnlockLedger
    )
      throw new StepError({ kind: 'refused', message: NOT_UNLOCKED })
    return {
      call: { method: 'withdraw' },
      key: null,
      amount: '0',
      context,
      clock,
    }
  }
  if (op.kind === 'withdraw-start') {
    // The server's own balance, read again now: a withdrawal already under
    // way, or nothing of the reader's own above the practice money, is
    // refused here, before the wallet is asked. The server's prepare does
    // not look (it needs an account only); the contract refuses both.
    const refused = startRefusal(await convex.query(api.balance.session, {}))
    if (refused) throw new StepError({ kind: 'refused', message: refused })
    const context = await convex.mutation(api.tabs.prepareWithdrawStart, {})
    return {
      call: { method: 'withdraw_start' },
      key: null,
      amount: '0',
      context,
      clock,
    }
  }
  if (op.kind === 'add' && !op.withQuickTips) {
    const context = await convex.mutation(api.tabs.prepareDeposit, {
      amount: op.amount,
    })
    return {
      call: { method: 'deposit', amount: op.amount },
      key: null,
      amount: op.amount,
      context,
      clock,
    }
  }
  // Never a key a request was already sent for, from any path.
  // Catch key-making and key-store refusals right here (before anything is
  // prepared or sent), never by guessing error names in `asStep`: only calls
  // inside `deviceKeyFor` belong to this browser's crypto and key store.
  let device: { publicKey: string; extractable: boolean }
  try {
    device = await deviceKeyFor(
      scope,
      deps.keys(),
      keysNotToReuse(deps, c.tabContractId, address),
      deps.locks()
    )
  } catch (error) {
    if (error instanceof StepError) throw error
    if (error instanceof NoCrossTabLocksError) throw refusal('cannot-keep')
    if (isTabClientError(error)) {
      if (error.code === 'PROTECTED_KEY_UNSUPPORTED')
        throw new StepError({ kind: 'no-key', cause: 'engine' })
      if (error.code === 'CRYPTO_UNAVAILABLE')
        throw new StepError({ kind: 'no-key', cause: 'failed' })
      if (error.code === 'STORAGE_UNAVAILABLE')
        throw new StepError({ kind: 'no-key', cause: 'no-storage' })
      if (error.code === 'INVALID_INPUT') throw error
    }
    throw new StepError({ kind: 'no-key', cause: 'no-storage' })
  }
  const plan = keyPlan({
    latestLedger: clock.sequence,
    tabBalanceAfter: op.kind === 'add' ? op.balanceAfter : op.balance,
    priceUsd: op.priceUsd,
  })
  const key = { publicKey: device.publicKey, ...plan }
  if (op.kind === 'add') {
    const context = await convex.mutation(api.tabs.prepareOpen, {
      amount: op.amount,
      ...key,
      extractable: device.extractable,
    })
    return {
      call: { method: 'open_session', amount: op.amount, key },
      key,
      amount: op.amount,
      context,
      clock,
    }
  }
  const context = await convex.mutation(api.tabs.prepareRegisterKey, {
    ...key,
    extractable: device.extractable,
  })
  return {
    call: { method: 'register_key', key },
    key,
    amount: '0',
    context,
    clock,
  }
}

/**
 * What the network shows now of what a request was to do, for a sheet whose
 * request `sent` did not go through as far as the page saw, or was never
 * sent. `read` answers from a ledger on (null: no answer), and `stillToDo`
 * tells whether its answer leaves the request's work to be done.
 *
 * "Paid": that very request went through. An answer that leaves it to be
 * done comes only once the request can no longer land. Null: not known yet.
 * It never throws.
 */
export type AfterRequest = <T>(
  sent: SentRequest | undefined,
  read: (since: number, c: SiteConfig) => Promise<T | null>,
  stillToDo: (now: T) => boolean
) => Promise<T | 'paid' | null>

export function createLiveServices(
  convex: ConvexReactClient,
  deps: LiveDeps = liveDeps()
): AddMoneyServices & { afterRequest: AfterRequest } {
  const { wallet } = deps
  /** Names the balance with the key: ids start again for each one, and the
   * server refuses another wallet's. */
  const stopOnServer = (keyId: number, readerAddress: string) =>
    convex.mutation(api.tabs.prepareRevokeKey, { keyId, readerAddress })
  /** Each approval's place in the reader's key setup, kept with the
   * signed call it returns (one scope per reader: `keyReservation.ts`). */
  const setups = new WeakMap<object, KeySetup>()
  /** Requests of this page that the network did not take, so they cannot
   * land, with the ledger it last answered at. */
  const notTaken = new Map<string, number | undefined>()
  /** The last setup step of this page could not save its note or record:
   * a second failure in a row reads as a browser that cannot save. */
  let notNotedBefore = false
  const refuse = (
    answer: ScopeRefusal | Exclude<SendAnswer, 'sent'>,
    cause: 'no-lock' | 'no-storage',
    joined = false
  ): StepError => {
    if (answer !== 'not-noted') return refusal(answer, cause, joined)
    const twice = notNotedBefore
    notNotedBefore = true
    return twice ? refusal('cannot-keep', 'no-storage') : refusal(answer)
  }
  /** What the network has of a request of this page. `over`: this page's
   * own send can no longer land, for the network refused it, ran it, or
   * closed a ledger after its time bound. (After a refusal for the fee,
   * another tab with the same transaction can still send it.) `since`: the
   * ledger that refused it, or the newest one read. */
  const ownRequest = async (sent: SentRequest, c: SiteConfig) => {
    const { ran, paid, ledger, closedAt } = await deps.lookUp(sent.hash, c)
    const refused = notTaken.has(sent.hash)
    const since = (refused ? notTaken.get(sent.hash) : undefined) ?? ledger
    if (refused) notTaken.set(sent.hash, since)
    const over = refused || ran || closedAt > sent.maxTime * 1000
    return { ran, paid, refused, over, since, ledger }
  }
  const afterRequest: AfterRequest = async (sent, read, stillToDo) => {
    try {
      const c = deps.config()
      const own = sent ? await ownRequest(sent, c) : null
      if (own?.paid) return 'paid'
      // Read at or after the ledger that answered the request: a node that
      // is behind still shows what another request has changed.
      const since = own?.since ?? (await deps.clock(c)).sequence
      let now = await read(since, c)
      // The network refuses by a ledger that this node can have yet to
      // read: "still to do" counts from the one after.
      if (own?.refused && now !== null && stillToDo(now))
        now = await read(since + 1, c)
      if (now === null) return null
      if (!stillToDo(now))
        // Done meanwhile, and it can be this request that did it: two
        // reviews built within one ledger are the same transaction.
        return sent && (await deps.lookUp(sent.hash, c)).paid ? 'paid' : now
      return !own || own.over ? now : null
    } catch {
      return null
    }
  }
  /** Whether a withdrawal of this reader's balance waits. No account is no
   * answer: a balance that can be withdrawn has one. */
  const waitsSince =
    (address: string) => async (since: number, c: SiteConfig) => {
      const wait = await deps.withdrawalWait(address, since, c)
      if (!wait.ok || !wait.account) return null
      return wait.unlockLedger === null
        ? ('none' as const)
        : ('waiting' as const)
    }
  /** Opens the reader's key setup for this request, or joins this page's
   * open one, or throws the refusal. */
  const openSetup = async (
    tab: string,
    reader: string,
    prepared: PreparedRequest
  ): Promise<KeySetup> => {
    const opened = await openKeySetup(deps, {
      tab,
      reader,
      maxTime: prepared.maxTime,
      ledgerOffset: prepared.ledgerOffset ?? 0,
      bound: () =>
        boundKeys(deps, { tabContractId: tab, readerAddress: reader }),
    })
    if (opened === 'in-progress') {
      // Another tab holds the setup: say when this browser lets it go.
      const until = setupHeldUntil(
        deps,
        tab,
        reader,
        prepared.ledgerOffset ?? 0
      )
      if (until !== null) throw new StepError({ kind: 'held-elsewhere', until })
    }
    if (typeof opened === 'string')
      throw refuse(opened, deps.locks() ? 'no-storage' : 'no-lock')
    return opened
  }
  return {
    signer: 'wallet',
    useReading: () => useLiveReading(deps, convex),
    reader() {
      // The client's own answer, which a change reaches before any render. A
      // page that lost its account keeps no answer (lib/auth/accountMove.ts).
      if ((convex as { retired?: boolean }).retired) return null
      try {
        const session = convex
          .watchQuery(api.balance.session, {})
          .localQueryResult()
        return session?.wallet
          ? { userId: session.userId, address: session.wallet.address }
          : null
      } catch {
        return null
      }
    },
    // Not yet (null) until the index applies the deposit: once every ask
    // has failed, the sheet says so rather than "still checking" for ever.
    useDepositReceipt: (txHash) =>
      useSteadyQuery(api.balance.depositReceipt, txHash ? { txHash } : 'skip', {
        lasting: 'throw',
      }),
    facts: (address) => deps.facts(address, deps.config()),
    async wallets() {
      const options = await wallet.listWallets()
      return options.map((o) => ({
        id: o.id,
        name: o.name,
        access: o.access,
        howToUse:
          o.access === 'unavailable'
            ? (o.unavailableReason ?? howToUse(o.access))
            : howToUse(o.access, o.webUrl ?? o.url),
        icon: o.icon,
        installUrl: o.url,
        unavailableReason: o.unavailableReason,
      }))
    },
    connection() {
      const c = wallet.getConnection()
      return c
        ? { address: c.address, walletId: c.walletId, walletName: c.walletName }
        : null
    },
    async connect(walletId) {
      try {
        const c = await wallet.connect({ walletId })
        return {
          address: c.address,
          walletId: c.walletId,
          walletName: c.walletName,
        }
      } catch (error) {
        throw asStep(error)
      }
    },
    async disconnect() {
      await wallet.disconnect().catch(() => {})
    },
    async link(stop) {
      // The reader went back: from then on nothing is asked of Quilltip
      // and nothing of the wallet (a request the wallet already holds stays
      // the wallet's to show), and no proof goes to Quilltip.
      const left = () => {
        if (stop?.aborted) throw new StepError({ kind: 'cancelled' })
      }
      try {
        const result = await proveWalletOwnership({
          wallet: {
            getConnection: () => wallet.getConnection(),
            signMessage: async (message) => {
              left()
              return wallet.signMessage(message)
            },
            signTransaction: async (xdr) => {
              left()
              return wallet.signTransaction(xdr)
            },
          },
          origin: window.location.origin,
          createChallenge: (args) => {
            left()
            return convex.mutation(api.walletLink.createWalletChallenge, args)
          },
          verifyChallenge: (args) => {
            left()
            return convex.mutation(api.walletLink.verifyWalletChallenge, {
              ...args,
              challengeId: args.challengeId as Id<'walletChallenges'>,
            })
          },
        })
        return result.address
      } catch (error) {
        throw asStep(error)
      }
    },
    async prepare(op, address) {
      try {
        const c = deps.config()
        const server = await prepareOnServer(deps, convex, op, address, c)
        // The server's answer must name this site's network, contract and
        // the linked address; anything else is never built.
        if (
          server.context.networkPassphrase !== c.passphrase ||
          server.context.tabContractId !== c.tabContractId ||
          server.context.readerAddress !== address
        )
          throw new StepError({
            kind: 'refused',
            message: 'Quilltip’s answer did not match this site’s network.',
          })
        // The time bound follows the ledger, as the network checks it.
        const ledgerOffset = server.clock.closedAt - deps.now()
        const maxTime =
          Math.floor((deps.now() + ledgerOffset) / 1000) + OPERATION_TTL_SECONDS
        const built = await assembleWithFee(
          deps,
          tabContractCall({
            call: server.call,
            source: address,
            tabContractId: c.tabContractId,
            networkPassphrase: c.passphrase,
            maxTime,
          }),
          c,
          FEE_LIMIT[op.kind]
        )
        const prepared: PreparedRequest = {
          requestId: crypto.randomUUID(),
          call: server.call.method as PreparedRequest['call'],
          contractId: c.tabContractId,
          amount: server.amount,
          key: server.key,
          clock: server.clock,
          fee: { stroops: built.fee, paidBy: 'wallet' },
          maxTime,
          ledgerOffset,
          payload: { kind: 'tx', xdr: built.xdr, hash: built.hash },
        }
        if (!addsMoney(prepared)) return prepared
        // Adding money cancels a withdrawal's wait. The index can be behind
        // a start from another tab or device, so the wait is read from the
        // network now, after the envelope's source and sequence are fixed:
        // the review shows it, and a later start by this wallet uses the
        // sequence, so this envelope could no longer land.
        const wait = await deps.withdrawalWait(
          address,
          built.simulationLedger,
          c
        )
        if (!wait.ok)
          throw new StepError({
            kind: 'withdrawal-check',
            reason: wait.reason,
            message: wait.message,
          })
        return {
          ...prepared,
          funding: {
            simulationLedger: built.simulationLedger,
            unlockLedger: wait.unlockLedger,
          },
        }
      } catch (error) {
        // A start the contract refuses because a withdrawal already started
        // (from another tab or device, and the server's balance does not
        // show it yet): said as that, and no second try can change it.
        // `withdraw_start` calls no other contract, so the code is the
        // Tab's own.
        if (
          op.kind === 'withdraw-start' &&
          error instanceof SimulationRefused &&
          error.contractCode === WITHDRAW_PENDING
        )
          throw new StepError({
            kind: 'refused',
            message: ALREADY_STARTED,
            retry: false,
          })
        // A withdrawal that is not waiting any more, and the server's
        // balance does not show it yet: the same, for its end. `withdraw`
        // calls only the token, whose own codes all end below this one.
        if (
          op.kind === 'withdraw' &&
          error instanceof SimulationRefused &&
          error.contractCode === NO_WITHDRAW_PENDING
        )
          throw new StepError({
            kind: 'refused',
            message: NOT_WAITING_ANY_MORE,
            retry: false,
            otherRequest: true,
          })
        throw asStep(
          error,
          address,
          op.kind === 'withdraw'
            ? withdrawRefusalWords
            : op.kind === 'withdraw-start'
              ? startRefusalWords
              : refusalWords
        )
      }
    },
    async warm() {
      // The kit and the envelope checks, so the press that approves waits
      // on nothing from the network before the wallet opens its window.
      await Promise.all([
        wallet.init(),
        import('@/lib/stellar/v2/wallet-signature'),
      ]).catch(() => {})
    },
    async approve(prepared, address, consent, still = () => true) {
      const c = deps.config()
      if (prepared.payload.kind !== 'tx')
        throw new StepError({ kind: 'not-ours' })
      const payload = prepared.payload
      // A call that adds money is approved only for the wait the reader
      // was shown: none, or the one the pressed button said it cancels.
      // With no record of that read, or another wait than the one agreed
      // to, the wallet is never asked.
      const funds = addsMoney(prepared)
      const shown = prepared.funding
      const agreed =
        shown && consent?.cancelsWithdrawal ? shown.unlockLedger : null
      if (funds && (!shown || shown.unlockLedger !== agreed))
        throw new StepError({
          kind: 'withdrawal-check',
          reason: 'changed',
          message: WITHDRAWAL_UNDER_WAY,
        })
      // The device key in the call must be one this browser holds, and one
      // no request was sent for yet: the contract gives a second
      // registration of the same public key a new key id with its own cap,
      // and until the indexer lists the first, the server cannot tell
      // (another tab, say, prepared with the same unsent key).
      if (prepared.key) {
        const held = await deps
          .keys()
          .getByPublicKey(
            { tabContractId: c.tabContractId, readerAddress: address },
            prepared.key.publicKey
          )
          .catch(() => null)
        if (!held) throw new StepError({ kind: 'not-ours' })
        // Bound already: registered by an earlier request. The key store is
        // shared by every tab at once, unlike the notes.
        if (held.info.keyIds.length > 0) throw refusal('sent-elsewhere')
      }
      const current = wallet.getConnection()
      if (!current)
        throw new StepError(
          stepFailureFromWallet(new WalletError('locked', 'Not connected'))
        )
      if (current.address !== address)
        throw new StepError({
          kind: 'wrong-account',
          expected: address,
          actual: current.address,
        })
      // The reader's key setup opens here, before the wallet: one setup at
      // a time per reader, in every tab.
      const key = prepared.key
      let setup: KeySetup | null = null
      if (key) {
        // The envelope's own source: the reader the key is registered for.
        let source: string
        try {
          source = deps.parse(payload.xdr, c).source
        } catch {
          throw new StepError({ kind: 'envelope-changed' })
        }
        if (source !== address) throw new StepError({ kind: 'not-ours' })
        setup = await openSetup(c.tabContractId, address, prepared)
        // The key was made at prepare: another request may have sent it
        // since.
        if (
          keysNotToReuse(deps, c.tabContractId, address).has(
            key.publicKey.toLowerCase()
          )
        ) {
          const joined = setup.joined
          setup.leave()
          throw refusal('sent-elsewhere', 'no-lock', joined)
        }
      }
      // The key store and the setup's lock can have kept this waiting: the
      // wallet is asked only for the reader the request was prepared for.
      if (!still()) {
        setup?.leave()
        throw new ReaderChanged()
      }
      // The same read again at the press, started before the wallet opens
      // and never awaited before it: a wallet's window must open inside
      // the reader's tap. Nothing leaves this step until it has passed.
      // Every other outcome is a stop: a wait that is not the one agreed
      // to, a wait that could not be read, a check that throws, and a
      // check with no answer in time.
      let stillAsAgreed: Promise<WithdrawalStop | null> | null = null
      if (funds && shown) {
        try {
          stillAsAgreed = deps
            .withdrawalRefusal(
              address,
              {
                simulationLedger: shown.simulationLedger,
                cancelUnlockLedger: agreed,
              },
              c
            )
            .catch(() => WITHDRAWAL_CHECK_FAILED)
        } catch {
          stillAsAgreed = Promise.resolve(WITHDRAWAL_CHECK_FAILED)
        }
      }
      // The wallet is asked to sign, and only to sign. Every wallet kind
      // answers through this one call (lib/stellar/v2/wallet), which
      // returns the signed envelope and submits nothing: a signed request
      // can be held back here because only this page can send it.
      let signedXdr: string
      try {
        signedXdr = (await wallet.signTransaction(payload.xdr, { address }))
          .signedTxXdr
      } catch (error) {
        setup?.leave()
        throw asStep(error, address)
      }
      if (stillAsAgreed) {
        const stop = await Promise.race([
          stillAsAgreed,
          deps
            .wait(WITHDRAWAL_CHECK_WAIT_MS)
            .then(() => WITHDRAWAL_CHECK_FAILED),
        ])
        if (stop) {
          // Approved, and never sent. The signed envelope ends with this
          // call: it is not kept, written down, reported or sent later,
          // and Try again builds a new request. Stellar testnet itself
          // accepts it only until its time bound, `prepared.maxTime`.
          setup?.leave()
          throw new StepError({
            kind: 'withdrawal-check',
            reason: stop.reason,
            message: stop.message,
            approved: true,
          })
        }
      }
      // Exactly what was shown, its fee included, or nothing is sent.
      let hash: string
      try {
        hash = deps.parse(signedXdr, c).hash
      } catch {
        setup?.leave()
        throw new StepError({ kind: 'envelope-changed' })
      }
      if (hash !== payload.hash) {
        setup?.leave()
        throw new StepError({ kind: 'envelope-changed' })
      }
      const signed = {
        requestId: prepared.requestId,
        kind: 'tx' as const,
        signedXdr,
      }
      if (setup) setups.set(signed, setup)
      return signed
    },
    async submit(signedCall, prepared, still = () => true) {
      const c = deps.config()
      if (signedCall.kind !== 'tx') throw new StepError({ kind: 'not-ours' })
      const { hash, source } = deps.parse(signedCall.signedXdr, c)
      const key = prepared.key
      let setup = setups.get(signedCall) ?? null
      // Approved elsewhere in this page: the setup opens, or is joined, now.
      if (key && !setup)
        setup = await openSetup(c.tabContractId, source, prepared)
      // One step before the send: the setup is still open, and the note is
      // written. Nothing is sent otherwise.
      if (key && setup) {
        const answer = await setup.sent({
          publicKey: key.publicKey,
          hash,
          maxTime: prepared.maxTime,
        })
        if (answer !== 'sent') {
          const joined = setup.joined
          setup.leave()
          setups.delete(signedCall)
          throw refuse(answer, 'no-lock', joined)
        }
        notNotedBefore = false
      }
      // A definite non-send: the note goes, and the setup ends.
      const refused = () => {
        if (!key || !setup) return
        setup.notSent(key.publicKey)
        setup.end()
        setups.delete(signedCall)
      }
      // The setup's lock can have kept this waiting: nothing is sent unless
      // the reader is still the one the request was prepared for. Once it
      // is on its way, it is tried again and followed whoever is signed in.
      if (!still()) {
        refused()
        throw new ReaderChanged()
      }
      let answeredAt: number | undefined
      for (let attempt = 0; attempt < 6; attempt++) {
        let result: Awaited<ReturnType<LiveDeps['send']>>
        try {
          result = await deps.send(signedCall.signedXdr, c)
        } catch {
          // It may have reached the network: the poll decides.
          return hash
        }
        if (result.status === 'PENDING' || result.status === 'DUPLICATE')
          return result.hash || hash
        if (result.status === 'ERROR') {
          notTaken.set(hash, result.latestLedger)
          refused()
          throw new StepError({ kind: 'failed' })
        }
        answeredAt = result.latestLedger
        const ledgerNow = deps.now() + (prepared.ledgerOffset ?? 0)
        if (ledgerNow + 2_000 > prepared.maxTime * 1000) break
        await deps.wait(2_000)
      }
      notTaken.set(hash, answeredAt)
      refused()
      throw new StepError({ kind: 'expired' })
    },
    async stopKey(keyId, address) {
      try {
        await stopOnServer(keyId, address)
      } catch (error) {
        if (convexErrorCode(error)?.code === 'TAB_READER_CHANGED')
          throw new ReaderChanged()
        throw asStep(error)
      }
      // This browser's copy goes at once: a key with no key material
      // cannot sign a tip, whatever the network says until the wallet
      // records the change.
      try {
        const c = deps.config()
        const scope = { tabContractId: c.tabContractId, readerAddress: address }
        const held = await deps.keys().get(scope, keyId)
        if (held) await deps.keys().forget(scope, held.info.publicKey)
      } catch {
        // Stopped in Quilltip either way.
      }
    },
    drop(signed) {
      // A signature that came after the reader left is never sent: this
      // attempt leaves the setup, which ends with its last attempt.
      const setup = setups.get(signed)
      setups.delete(signed)
      setup?.leave()
    },
    async retireAfterBind(address) {
      // A bound key needs no hold: its note guards it until it is cleared.
      try {
        const tab = deps.config().tabContractId
        const bound = await boundKeys(deps, {
          tabContractId: tab,
          readerAddress: address,
        })
        scopeKeysBound(tab, address, bound)
      } catch {
        // Kept until the page closes.
      }
      try {
        await retireAfterBind({
          scope: {
            tabContractId: deps.config().tabContractId,
            readerAddress: address,
          },
          store: deps.keys(),
          stop: (keyId) => stopOnServer(keyId, address),
          now: deps.now(),
          storage: deps.storage(),
        })
      } catch {
        // Best effort: the payments engine retires on its next read too.
      }
    },
    async forgetKey(keyId, address) {
      try {
        const c = deps.config()
        const scope = { tabContractId: c.tabContractId, readerAddress: address }
        const held = await deps.keys().get(scope, keyId)
        if (held) await deps.keys().forget(scope, held.info.publicKey)
      } catch {
        // Nothing held here.
      }
    },
    wake() {
      // Asks Quilltip to read the network soon. An older backend has no
      // such function, and the request can fail: neither is told to
      // anyone, and the regular read each minute still follows.
      try {
        void convex
          .mutation(api.tabs.refreshAfterWalletConfirmation, {})
          .catch(() => {})
      } catch {
        // Not asked.
      }
    },
    async poll(hash, maxTime, signal) {
      const c = deps.config()
      const result = await deps.poll(hash, maxTime, signal, c)
      // Failed on the network: it never registered its key. A time-out only
      // means it was not seen by its time bound, so the note stays and the
      // key reads as confirming; a retry then uses a new key.
      // Confirmed: the setup stays open until the key is bound here.
      // Timed out: until its deadline. Failed: it ends now.
      if (result === 'FAILED' && !signal.aborted)
        requestFailed(deps, c.tabContractId, hash)
      return result
    },
    async withdrawnAmount(hash) {
      // `Tab.withdraw` returns the i128 it paid: a bigint here.
      try {
        const value = await deps.returned(hash, deps.config())
        return typeof value === 'bigint' && value >= BigInt(0)
          ? value.toString()
          : null
      } catch {
        return null
      }
    },
    withdrawalNow: (address, sent) =>
      afterRequest(sent, waitsSince(address), (now) => now === 'waiting'),
    withdrawalAfterStart: (address, sent) =>
      afterRequest(sent, waitsSince(address), (now) => now === 'none'),
    approvalNow: (address, keyId, sent) =>
      afterRequest(
        sent,
        (since, c) => deps.approval(address, keyId, since, c),
        (now) => now === 'on'
      ),
    async requestNow(sent) {
      try {
        const own = await ownRequest(sent, deps.config())
        if (own.paid) return 'paid'
        // The network refuses by a ledger that this node can have yet to
        // read: the one after shows whether the request was in already.
        if (own.refused && !own.ran && own.ledger <= own.since) return null
        return own.over ? 'over' : null
      } catch {
        return null
      }
    },
    afterRequest,
    now: () => deps.now(),
  }
}
