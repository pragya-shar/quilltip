'use client'

/**
 * The state machine of one wallet-signed tab operation: open a tab, top up,
 * set up quick tips on this device (a new key), revoke a key, close the tab,
 * withdraw, and collect tab earnings. One runs at a time.
 *
 * - Every failure maps through the payment kit (`viewFromTxOutcome`,
 *   `refusalFromTabError`), so the screens show the kit's states.
 * - The indexed tab state confirms the operation (`phaseFromTabOperation`);
 *   polling only drives the UI.
 * - The operation in flight is noted in `sessionStorage`, so a reload in the
 *   middle resumes it ("Checking whether this payment went through")
 *   instead of offering to start again.
 * - A new key is generated before the prepare, and a pending key is reused
 *   after a declined or failed wallet step (README: keep it and retry with
 *   the same public key). That key step has a time limit
 *   (`lib/tab-ui/key-step.ts`, #700).
 */
import {
  KeyReservationRefused,
  keysNotToReuse,
  openKeySetup,
  setupHeldUntil,
  requestFailed,
  type KeySetup,
} from '@/lib/addMoney/keyReservation'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  refusalFromTabError,
  viewFromTxOutcome,
  type ContractNotice,
  type PaymentFailure,
  type TabRefusal,
} from '@/lib/payments/failures'
import { HIGH_FEE_TITLE, keyOffFeeWords } from '@/lib/payments/highFee'
import {
  tabOperationApplied,
  type ClientStep,
  type ProgressSource,
  type TabOperation,
  type TabSnapshot,
  type WalletGateState,
} from '@/lib/payments/ui-state'
import { FAILURE_COPY, quickTipsHeldElsewhere } from '@/lib/copy/payment-states'
import { heldElsewhereWords } from '@/lib/addMoney/words'
import { POLL_GRACE_SECONDS } from '@/lib/stellar/v2/tx'
import {
  readPendingOperation,
  writePendingOperation,
  type PendingOperation,
} from '@/lib/tab-ui/device-memory'
import { keyPlan } from '@/lib/tab-ui/key-plan'
import { isTabClientError } from '@/lib/stellar/v2/tab'
import {
  KEY_STEP_LIMIT_MS,
  KeyStepTimeout,
  deviceKeyWithinLimit,
  localKeysWithinLimit,
} from '@/lib/tab-ui/key-step'
import { addUnits } from '@/lib/tab-ui/amounts'
import {
  DepositWithdrawalStop,
  runTabOperation,
} from '@/lib/tab-ui/operation-flow'
import type {
  MyTab,
  MyTabEarnings,
  TabCall,
  TabServices,
} from '@/lib/tab-ui/types'
import type { DeviceKey } from './useDeviceKey'

export type TabFlow = PendingOperation['flow']

export type OperationRequest =
  | { flow: 'tab-open'; amount: string }
  | { flow: 'tab-top-up'; amount: string; cancelUnlockLedger?: number | null }
  | { flow: 'tab-new-key' }
  | {
      flow: 'tab-revoke-key'
      keyId: number
      /** `this` only when this browser holds the key; `that` otherwise. */
      device?: 'this' | 'that'
    }
  | { flow: 'tab-close' }
  | { flow: 'tab-withdraw' }
  | { flow: 'collect' }

type Running = {
  request: OperationRequest
  /** Confirmation inputs. */
  before?: string
  publicKey?: string
  wasClosing?: boolean
  step: ClientStep | null
  sent: boolean
  hash: string | null
  maxTime: number | null
  poll: 'SUCCESS' | 'FAILED' | 'TIMEOUT' | null
  declined: boolean
  /** Not sent: show `failed` with this copy (nothing moved). */
  failure: PaymentFailure | null
  /** That failure cannot be tried again here (a key setup that waits on
   * another tab, or a browser that cannot keep a key). */
  final?: boolean
  /** Another tab holds the setup until this time (device ms): Try again
   * appears then, and the words say "now". */
  heldUntil?: number
  /** Restored after a reload. */
  resumed: boolean
}

export type OperationView =
  | { kind: 'idle' }
  /** Render `TransactionProgress` with this source. */
  | {
      kind: 'progress'
      flow: TabFlow
      source: ProgressSource
      failure: PaymentFailure | null
      txHash: string | null
      amount: string | null
      /** A top-up that cancelled a pending withdrawal. */
      cancelledWithdrawal: boolean
      /** False after a reload resumed it: the view must leave focus alone. */
      startedByUser: boolean
      /** False when trying again cannot help: no Try again. */
      retryAllowed: boolean
    }
  /** Nothing was signed: a wallet gate state to resolve first. */
  | { kind: 'gate'; flow: TabFlow; gate: WalletGateState }
  /** Nothing was signed: a standing condition the chain reported. */
  | { kind: 'notice'; flow: TabFlow; notice: ContractNotice }
  /** Convex refused before anything was built. */
  | { kind: 'refusal'; flow: TabFlow; refusal: TabRefusal }

type Stopped =
  | { kind: 'gate'; flow: TabFlow; gate: WalletGateState }
  | { kind: 'notice'; flow: TabFlow; notice: ContractNotice }
  | { kind: 'refusal'; flow: TabFlow; refusal: TabRefusal }

const MISMATCH_COPY: Record<
  'network' | 'contract' | 'address',
  PaymentFailure
> = {
  network: {
    title: 'This request does not match Quilltip’s settings',
    detail: 'Quilltip prepared it for another network. Nothing was signed.',
  },
  contract: {
    title: 'This request does not match Quilltip’s settings',
    detail: 'Quilltip prepared it for another contract. Nothing was signed.',
  },
  address: {
    title: 'This request does not match your wallet',
    detail: 'Quilltip prepared it for another address. Nothing was signed.',
  },
}

const UNREACHABLE: PaymentFailure = {
  title: 'Quilltip could not prepare this',
  detail: 'Check your connection and try again. Nothing was sent.',
}

function snapshotOf(tab: MyTab | null | undefined): TabSnapshot {
  // An account that exists only because an open was prepared confirms
  // nothing: it is OPEN with no Tab event indexed yet (#547).
  if (!tab || !tab.onChain) return null
  return {
    status: tab.status,
    confirmedBalance: tab.confirmedBalance,
    keys: tab.keys.map((k) => ({ keyId: String(k.keyId), revoked: k.revoked })),
  }
}

/** The kit's tab operation, with what confirms it. */
function kitOperation(
  running: Running,
  tab: MyTab | null | undefined,
  earnings: MyTabEarnings | null | undefined
): { operation: TabOperation; snapshot: TabSnapshot } {
  // Before we send, an opening or a higher balance belongs to another
  // request. It cannot confirm this device's refused or pending deposit.
  const deposit =
    running.request.flow === 'tab-open' || running.request.flow === 'tab-top-up'
  const snapshot = deposit && !running.sent ? null : snapshotOf(tab)
  switch (running.request.flow) {
    case 'tab-open':
      return { operation: { flow: 'tab-open' }, snapshot }
    case 'tab-top-up':
      return {
        operation: { flow: 'tab-top-up', before: running.before ?? '0' },
        snapshot,
      }
    case 'tab-new-key': {
      const key = tab?.keys.find(
        (k) => k.publicKey !== null && k.publicKey === running.publicKey
      )
      return {
        operation: {
          flow: 'tab-new-key',
          keyId: key ? String(key.keyId) : 'unregistered',
        },
        snapshot,
      }
    }
    case 'tab-revoke-key':
      return {
        operation: {
          flow: 'tab-revoke-key',
          keyId: String(running.request.keyId),
        },
        snapshot,
      }
    case 'tab-close':
      return { operation: { flow: 'tab-close' }, snapshot }
    case 'tab-withdraw':
      return {
        operation: {
          flow: 'tab-withdraw',
          succeeded:
            running.sent && running.hash !== null && running.poll === 'SUCCESS',
        },
        snapshot,
      }
    case 'collect':
      // Collected earnings rise when the indexer applies `Claimed`; read as
      // a balance that must rise above its value when the claim started.
      return {
        operation: { flow: 'tab-top-up', before: running.before ?? '0' },
        snapshot: earnings
          ? { status: 'OPEN', confirmedBalance: earnings.collected, keys: [] }
          : null,
      }
  }
}

export type TabOperationContext = {
  /** The reader's tab screens run tab operations; the writer's panel collects. */
  surface: 'reader' | 'writer'
  services: TabServices
  address: string | null
  gate: WalletGateState
  tab: MyTab | null | undefined
  earnings?: MyTabEarnings | null
  device: DeviceKey
}

export function useTabOperation(ctx: TabOperationContext) {
  const { services, address, tab, earnings } = ctx
  const [running, setRunningState] = useState<Running | null>(null)
  // Held by another tab until a time: at that time Try again appears, and
  // the words say "now". No countdown in between.
  const heldUntil = running?.heldUntil
  useEffect(() => {
    if (heldUntil === undefined) return
    const open = () =>
      setRunningState((r) =>
        r && r.heldUntil === heldUntil
          ? {
              ...r,
              final: false,
              failure: quickTipsHeldElsewhere(
                heldElsewhereWords(heldUntil, heldUntil)
              ),
            }
          : r
      )
    const wait = heldUntil - Date.now()
    if (wait <= 0) return open()
    const timer = setTimeout(open, wait)
    return () => clearTimeout(timer)
  }, [heldUntil])
  const [stopped, setStoppedState] = useState<Stopped | null>(null)
  /** One hold per reader, cleared only by the run that set it: another
   * reader's run never keeps this one waiting, and a reader's own run
   * still running (hidden while another reader was signed in) holds it,
   * whatever other readers did meanwhile. */
  const busy = useRef(new Map<string, number>())
  /** Each run's own poll: one run never stops another's. */
  const aborts = useRef(new Map<number, AbortController>())
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx
  // Another reader signed in: nothing of the earlier reader's operation
  // shows or can be tried again, and its later steps write nothing here.
  // The run number changes with the committed state only; `run` follows it
  // once committed. No reader for a moment (the sign-in lapsing) hides the
  // operation and keeps it: the same reader sees it again.
  const [owner, setOwner] = useState({ address, run: 0 })
  if (address !== null && address !== owner.address) {
    setOwner({ address, run: owner.run + 1 })
    setRunningState(null)
    setStoppedState(null)
  }
  const shown = address !== null && address === owner.address
  const run = useRef(owner.run)
  useLayoutEffect(() => {
    run.current = owner.run
  }, [owner.run])

  // Resume an operation noted before a reload.
  useEffect(() => {
    if (!address) return
    // This reader's own run is still live: it shows its own result.
    if (busy.current.has(address)) return
    const pending = readPendingOperation()
    if (!pending || pending.reader !== address) return
    const request = requestOf(pending)
    if (!request) return
    if ((request.flow === 'collect') !== (ctxRef.current.surface === 'writer'))
      return
    setRunningState({
      request,
      before: pending.before,
      publicKey: pending.publicKey,
      step: null,
      sent: Boolean(pending.hash),
      hash: pending.hash ?? null,
      maxTime: pending.maxTime,
      poll: null,
      declined: false,
      failure: null,
      resumed: true,
    })
    const controller = new AbortController()
    const key = run.current
    const map = aborts.current
    map.set(key, controller)
    const deadline = (pending.maxTime + POLL_GRACE_SECONDS) * 1000
    if (pending.hash) {
      void services
        .poll(pending.hash, pending.maxTime, controller.signal)
        .then((poll) => {
          if (!controller.signal.aborted)
            setRunningState((r) => (r ? { ...r, poll } : r))
        })
        .catch(() => {})
    } else {
      const timer = setTimeout(
        () =>
          setRunningState((r) =>
            r && !r.sent ? { ...r, poll: 'TIMEOUT' } : r
          ),
        Math.max(0, deadline - services.now())
      )
      controller.signal.addEventListener('abort', () => clearTimeout(timer))
    }
    return () => {
      controller.abort()
      if (map.get(key) === controller) map.delete(key)
    }
  }, [address, services])

  const applied = useMemo(() => {
    if (!running) return false
    const { operation, snapshot } = kitOperation(running, tab, earnings)
    return tabOperationApplied(operation, snapshot)
  }, [running, tab, earnings])

  // The indexed state confirmed it: forget the note.
  useEffect(() => {
    if (applied) writePendingOperation(null)
  }, [applied])

  const start = useCallback(async (request: OperationRequest) => {
    const { services, address, gate, tab, earnings, device } = ctxRef.current
    // This run writes only while its reader is the one signed in.
    const mine = run.current
    const live = () => run.current === mine
    const setRunning: typeof setRunningState = (value) => {
      if (live()) setRunningState(value)
    }
    const setStopped: typeof setStoppedState = (value) => {
      if (live()) setStoppedState(value)
    }
    const config = services.config()
    if (address && busy.current.has(address)) return
    if (!address || !config || gate.kind !== 'ready') {
      if (gate.kind !== 'ready') {
        setStopped({ kind: 'gate', flow: request.flow, gate })
      }
      return
    }
    busy.current.set(address, mine)
    setStopped(null)
    aborts.current.get(mine)?.abort()
    /** This run's own poll, gone from the map when the run ends. */
    let polling: AbortController | null = null
    const base: Running = {
      request,
      step: 'simulating',
      sent: false,
      hash: null,
      maxTime: null,
      poll: null,
      declined: false,
      failure: null,
      resumed: false,
      wasClosing:
        request.flow === 'tab-top-up' && request.cancelUnlockLedger != null,
    }
    setRunning(base)
    try {
      let call: TabCall
      let prepare: (() => ReturnType<TabServices['prepareDeposit']>) | null
      const note: Partial<PendingOperation> = {}
      /** The device key this operation sends, reserved before the wallet. */
      let sendsKey: string | null = null
      /** This browser's keys that are bound to an id. */
      let bound: ReadonlySet<string> = new Set()
      /** Ledger time minus device time, ms, for a key setup. */
      let ledgerOffset = 0
      switch (request.flow) {
        case 'tab-open':
        case 'tab-new-key': {
          const scope = device.scope
          if (!scope) throw new Error('No key scope')
          // No key is made where it cannot be reserved for one page.
          if (!services.locksSupported()) {
            setRunning({
              ...base,
              step: null,
              poll: 'FAILED',
              failure: FAILURE_COPY.noQuickTipsHere,
            })
            return
          }
          // The setup itself opens at the send, before the wallet: one setup
          // at a time per reader, shared with Add money.
          const reservations = services.reservations()
          // One time limit for the whole key step, this read included.
          const limitMs = services.keyStepLimitMs ?? KEY_STEP_LIMIT_MS
          const began = Date.now()
          // Not read yet on this page: read now, so a pending key is
          // reused rather than a second one made.
          const localKeys =
            device.localKeys === undefined
              ? await localKeysWithinLimit({
                  store: services.keyStore(),
                  scope,
                  limitMs,
                })
              : (device.localKeys ?? [])
          bound = new Set(
            localKeys
              .filter((k) => k.keyIds.length > 0)
              .map((k) => k.publicKey.toLowerCase())
          )
          // Never a key a request was sent for, from any path.
          const avoid = keysNotToReuse(
            reservations,
            config.tabContractId,
            address
          )
          // At the limit this attempt stops here, before anything is
          // prepared or signed (#700).
          const key = await deviceKeyWithinLimit({
            store: services.keyStore(),
            scope,
            localKeys: localKeys.filter(
              (k) => !avoid.has(k.publicKey.toLowerCase())
            ),
            refresh: device.refresh,
            limitMs: Math.max(0, limitMs - (Date.now() - began)),
          })
          const latest = await services.latestLedger()
          // The time bound and the setup's deadline follow the ledger.
          ledgerOffset = latest.closedAt - services.now()
          const balanceAfter =
            request.flow === 'tab-open'
              ? addUnits(tab?.confirmedBalance ?? '0', request.amount)
              : (tab?.confirmedBalance ?? '0')
          const plan = keyPlan({
            latestLedger: latest.sequence,
            tabBalanceAfter: balanceAfter,
          })
          const params = {
            publicKey: key.info.publicKey,
            validUntil: plan.validUntil,
            spendLimit: plan.spendLimit,
            extractable: key.info.extractable,
          }
          note.publicKey = key.info.publicKey
          base.publicKey = key.info.publicKey
          sendsKey = key.info.publicKey
          const { extractable: _extractable, ...onChainKey } = params
          if (request.flow === 'tab-open') {
            note.amount = request.amount
            call = {
              method: 'open_session',
              amount: request.amount,
              key: onChainKey,
            }
            prepare = () =>
              services.prepareOpen({ ...params, amount: request.amount })
          } else {
            call = { method: 'register_key', key: onChainKey }
            prepare = () => services.prepareRegisterKey(params)
          }
          break
        }
        case 'tab-top-up':
          note.before = tab?.confirmedBalance ?? '0'
          note.amount = request.amount
          base.before = note.before
          call = {
            method: 'deposit',
            amount: request.amount,
            cancelUnlockLedger: request.cancelUnlockLedger,
          }
          prepare = () => services.prepareDeposit({ amount: request.amount })
          break
        case 'tab-revoke-key':
          note.keyId = request.keyId
          call = { method: 'revoke_key', keyId: request.keyId }
          prepare = () =>
            services.prepareRevokeKey({
              keyId: request.keyId,
              readerAddress: address,
            })
          break
        case 'tab-close':
          call = { method: 'withdraw_start' }
          prepare = () => services.prepareWithdrawStart()
          break
        case 'tab-withdraw':
          call = { method: 'withdraw' }
          prepare = () => services.prepareWithdraw()
          break
        case 'collect':
          note.before = earnings?.collected ?? '0'
          base.before = note.before
          call = { method: 'claim' }
          prepare = null
          break
      }
      setRunning({ ...base })
      const startedAt = services.now()
      const result = await runTabOperation({
        prepare,
        call,
        expected: {
          networkPassphrase: config.networkPassphrase,
          tabContractId: config.tabContractId,
          address,
        },
        send: async (req, onStep) => {
          if (!sendsKey) return services.send(req, onStep)
          // The reader's key setup opens before the wallet, shared with Add
          // money: one setup at a time per reader, in every tab.
          const deps = services.reservations()
          const opened = await openKeySetup(deps, {
            tab: config.tabContractId,
            reader: address,
            maxTime: req.maxTime,
            ledgerOffset,
            bound: async () => bound,
          })
          if (typeof opened === 'string')
            throw new KeyReservationRefused(
              opened,
              opened === 'in-progress'
                ? setupHeldUntil(
                    deps,
                    config.tabContractId,
                    address,
                    ledgerOffset
                  )
                : null
            )
          const setup: KeySetup = opened
          const key = sendsKey
          if (
            keysNotToReuse(deps, config.tabContractId, address).has(
              key.toLowerCase()
            )
          ) {
            setup.leave()
            throw new KeyReservationRefused('sent-elsewhere')
          }
          let sent = false
          try {
            const outcome = await services.send(req, onStep, async (hash) => {
              // One step before the send: the setup is still open, and the
              // note is written. Nothing is sent otherwise.
              const answer = await setup.sent({
                publicKey: key,
                hash,
                maxTime: req.maxTime,
              })
              if (answer !== 'sent') throw new KeyReservationRefused(answer)
              sent = true
            })
            if (outcome.status !== 'sent') {
              // Refused before the network took it: definitely not sent.
              if (sent) {
                setup.notSent(key)
                setup.end()
              } else setup.leave()
            }
            return outcome
          } catch (error) {
            // Stopped before the send: this attempt leaves the setup. After
            // the note it may have left: the setup stays until its key is
            // bound, or its deadline.
            if (!sent) setup.leave()
            throw error
          }
        },
        poll: async (hash, maxTime) => {
          const controller = new AbortController()
          polling = controller
          aborts.current.set(mine, controller)
          const result = await services.poll(hash, maxTime, controller.signal)
          // Failed: never registered. Its note goes and the setup ends.
          if (sendsKey && result === 'FAILED' && !controller.signal.aborted)
            requestFailed(services.reservations(), config.tabContractId, hash)
          return result
        },
        nowSeconds: () =>
          Math.floor((services.now() + (sendsKey ? ledgerOffset : 0)) / 1000),
        onStep: (step) =>
          setRunning((r) =>
            r ? { ...r, step: step === 'preparing' ? 'simulating' : step } : r
          ),
        onSent: (hash, maxTime) => {
          writePendingOperation({
            flow: request.flow,
            reader: address,
            ...note,
            hash,
            maxTime,
            startedAt,
          })
          setRunning((r) => (r ? { ...r, sent: true, hash, maxTime } : r))
        },
      })
      switch (result.kind) {
        case 'sent':
          setRunning((r) => (r ? { ...r, poll: result.poll } : r))
          return
        case 'refused':
          setRunning(null)
          setStopped({
            kind: 'refusal',
            flow: request.flow,
            refusal: refusalFromTabError(result.code),
          })
          return
        case 'unreachable':
          setRunning({
            ...base,
            step: null,
            poll: 'FAILED',
            failure: UNREACHABLE,
          })
          return
        case 'mismatch':
          setRunning({
            ...base,
            step: null,
            poll: 'FAILED',
            failure: MISMATCH_COPY[result.field],
          })
          return
        case 'not-sent': {
          const { outcome } = result
          // The key is off in Quilltip (its prepare answered); the network
          // has not recorded it, because the fee is far above normal.
          if (
            outcome.status === 'fee_too_high' &&
            request.flow === 'tab-revoke-key'
          ) {
            setRunning({
              ...base,
              step: null,
              poll: 'FAILED',
              failure: {
                title: HIGH_FEE_TITLE,
                detail: keyOffFeeWords(
                  outcome.feeStroops,
                  request.device ?? 'that'
                ),
              },
            })
            return
          }
          const view = viewFromTxOutcome(outcome, { what: 'this request' })
          switch (view.show.kind) {
            case 'cancelled':
              setRunning(null)
              return
            case 'declined':
              setRunning({ ...base, step: null, declined: true })
              return
            case 'failed':
              setRunning({
                ...base,
                step: null,
                poll: 'FAILED',
                failure: view.show.failure,
              })
              return
            case 'gate':
              setRunning(null)
              setStopped({
                kind: 'gate',
                flow: request.flow,
                gate: view.show.gate,
              })
              return
            case 'notice':
              setRunning(null)
              setStopped({
                kind: 'notice',
                flow: request.flow,
                notice: view.show.notice,
              })
              return
            case 'sent':
              return
          }
        }
      }
    } catch (error) {
      if (error instanceof DepositWithdrawalStop) {
        // Done returns to the balance. Retrying the old request would repeat
        // the earlier choice without showing the new withdrawal.
        setRunning({
          ...base,
          step: null,
          poll: 'FAILED',
          failure: { title: 'No money was added', detail: error.message },
          final: true,
        })
        return
      }
      // The key was not reserved: nothing was asked of the wallet or sent.
      if (error instanceof KeyReservationRefused) {
        if (error.result === 'in-progress' && error.until !== null) {
          setRunning({
            ...base,
            step: null,
            poll: 'FAILED',
            failure: quickTipsHeldElsewhere(
              heldElsewhereWords(error.until, services.now())
            ),
            final: services.now() < error.until,
            heldUntil: error.until,
          })
          return
        }
        setRunning({
          ...base,
          step: null,
          poll: 'FAILED',
          failure:
            error.result === 'cannot-keep'
              ? FAILURE_COPY.noQuickTipsHere
              : error.result === 'busy'
                ? FAILURE_COPY.quickTipsBusy
                : error.result === 'ended'
                  ? FAILURE_COPY.quickTipsTooLate
                  : error.result === 'not-noted'
                    ? FAILURE_COPY.quickTipsNotSaved
                    : error.result === 'confirming' ||
                        error.result === 'this-page'
                      ? FAILURE_COPY.quickTipsConfirming
                      : FAILURE_COPY.quickTipsInProgress,
          // A busy lock, a request out of time, or a note not saved may work
          // on a second try.
          final:
            error.result !== 'busy' &&
            error.result !== 'ended' &&
            error.result !== 'not-noted',
        })
        return
      }
      // This browser cannot hold a protected key: no key, and no retry
      // here (#764). Nothing was prepared or signed.
      if (
        isTabClientError(error) &&
        error.code === 'PROTECTED_KEY_UNSUPPORTED'
      ) {
        ctxRef.current.device.markUnprotected()
        setRunning(null)
        setStopped({
          kind: 'refusal',
          flow: request.flow,
          refusal: { kind: 'key-unprotected' },
        })
        return
      }
      // The key step ran out of time or made no key after its attempts
      // (#764), key storage failed, or an unexpected error came before
      // anything was signed.
      setRunning({
        ...base,
        step: null,
        poll: 'FAILED',
        failure:
          error instanceof KeyStepTimeout ||
          (isTabClientError(error) && error.code === 'CRYPTO_UNAVAILABLE')
            ? FAILURE_COPY.keyTimedOut
            : FAILURE_COPY.notSent,
      })
    } finally {
      if (busy.current.get(address) === mine) busy.current.delete(address)
      if (polling && aborts.current.get(mine) === polling)
        aborts.current.delete(mine)
      void ctxRef.current.device.refresh()
    }
  }, [])

  const retry = useCallback(() => {
    if (running && shown) void start(running.request)
  }, [running, shown, start])

  const reset = useCallback(() => {
    aborts.current.get(run.current)?.abort()
    writePendingOperation(null)
    setRunningState(null)
    setStoppedState(null)
  }, [])

  const view = useMemo<OperationView>(() => {
    if (!shown) return { kind: 'idle' }
    if (stopped) return stopped
    if (!running) return { kind: 'idle' }
    const { operation, snapshot } = kitOperation(running, tab, earnings)
    const request = running.request
    return {
      kind: 'progress',
      flow: request.flow,
      source: {
        tabOperation: operation,
        tab: snapshot,
        step: running.step,
        sent: running.sent,
        poll: running.poll,
        declined: running.declined,
      },
      failure: running.failure,
      // A timeout does not say whether the withdrawal went through. Once the
      // tab is no longer closing there is nothing to send again.
      retryAllowed:
        !running.final &&
        !(request.flow === 'tab-withdraw' && snapshot?.status === 'OPEN'),
      txHash: running.hash,
      amount:
        request.flow === 'tab-open' || request.flow === 'tab-top-up'
          ? request.amount
          : null,
      cancelledWithdrawal:
        request.flow === 'tab-top-up' && running.wasClosing === true,
      startedByUser: !running.resumed,
    }
  }, [running, stopped, tab, earnings, shown])

  return {
    view,
    /** True while an operation runs and has not reached a result. */
    active:
      running !== null &&
      !applied &&
      running.poll === null &&
      !running.declined,
    applied,
    /**
     * Sent and not failed, waiting for the indexed tab state to confirm it:
     * the flow, or null.
     */
    confirming:
      running !== null &&
      !applied &&
      running.sent &&
      !running.declined &&
      running.failure === null &&
      (running.poll === null || running.poll === 'SUCCESS')
        ? running.request.flow
        : null,
    start,
    retry,
    reset,
  }
}

function requestOf(pending: PendingOperation): OperationRequest | null {
  switch (pending.flow) {
    case 'tab-open':
      return { flow: 'tab-open', amount: pending.amount ?? '0' }
    case 'tab-top-up':
      return { flow: 'tab-top-up', amount: pending.amount ?? '0' }
    case 'tab-new-key':
      return { flow: 'tab-new-key' }
    case 'tab-revoke-key':
      return typeof pending.keyId === 'number'
        ? { flow: 'tab-revoke-key', keyId: pending.keyId }
        : null
    case 'tab-close':
      return { flow: 'tab-close' }
    case 'tab-withdraw':
      return { flow: 'tab-withdraw' }
    case 'collect':
      return { flow: 'collect' }
  }
}
