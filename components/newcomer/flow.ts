import type { SignInIntent } from '@/lib/auth/intent'
import {
  SLOW_AFTER_MS,
  firstTip,
  firstTipUnderWay,
  firstTipWriter,
} from '@/shell/firstTip'
import {
  NewcomerError,
  type CreatedPasskey,
  type NewcomerFailure,
  type NewcomerServices,
  type OpenedAccount,
  type PasskeySupport,
  type Prepared,
  type PreparedDeposit,
  type SignedDeposit,
} from './services'
import { giftMark } from './giftMark'
import { words, type Refusal } from './words'

export type TipIntent = Extract<SignInIntent, { kind: 'tip' }>

/** A neutral line under the start sheet's primary, after something
 * stopped the first try. None is an error: nothing the reader did went
 * wrong, and nothing was sent. */
export type StartNote = 'cancelled' | 'failed' | 'exists' | 'offline'

/** What the sheet shows. */
export type View =
  /** The sheet opened; what the tap needs is on its way. */
  | { name: 'preparing' }
  | { name: 'start'; note: StartNote | null }
  | { name: 'unsupported'; why: Exclude<PasskeySupport, 'yes'> }
  /** No first tip with a passkey now, known before the press: the other
   * ways in, and no passkey asked for. */
  | { name: 'no-gift' }
  /** The system's passkey sheet is up. */
  | { name: 'prompting' }
  /** The two-step path's second screen. */
  | { name: 'have'; ready: boolean; slow: boolean; approving: boolean }
  | { name: 'account-failed' }
  /** Another tab of this browser is making the account: nothing here. */
  | { name: 'other-tab' }
  /** This page's first tip is still opening its account (a press on
   * another article or line): nothing is sent from this press. */
  | { name: 'still-opening' }
  | { name: 'refused'; reason: Refusal }
  /** The sheet is closed; the tip bar shows the rest. */
  | { name: 'away' }

export type FlowUi = {
  /** Opens the first-tip sheet again over the page (after a refusal). */
  open(intent: TipIntent): void
  close(): void
  toast(input: { title: string; body?: string }): void
}

export type TabLock = {
  /** False when another tab is making an account right now. */
  take(): boolean
  release(): void
}

type Deps = {
  services: NewcomerServices
  ui: FlowUi
  lock: TabLock
  after?: (ms: number, run: () => void) => () => void
  /** Marks for timing the first minute (performance.mark in a browser). */
  mark?: (name: string) => void
}

/** Past this, the two-step button says the wait is long. */
export const SLOWER_AFTER_MS = 10_000

/** The longest a first tip may wait for its account and gift after the
 * passkey. Past it the tip is not sent, and the sheet says where the
 * account stands. */
export const FLOW_LIMIT_MS = 30_000

/** How often a sent, unconfirmed grant is asked again. */
export const PENDING_RETRY_MS = 3_000

type Listener = () => void

/**
 * A newcomer's first tip, from the sheet's open to the tip handed to the
 * bar. One per page: the account it makes is the browser's.
 *
 * The rule it keeps: nothing reads as sent until the bar's controller has
 * the server's acceptance. Every way out before that says nothing was
 * sent.
 */
export function createFlow(deps: Deps) {
  const { services, ui, lock } = deps
  const after =
    deps.after ??
    ((ms: number, run: () => void) => {
      const id = setTimeout(run, ms)
      return () => clearTimeout(id)
    })
  const mark = deps.mark ?? (() => {})

  let view: View = { name: 'preparing' }
  let intent: TipIntent | null = null
  let prepared: Prepared | null = null
  /** The run under way: its mode and gift, kept after its challenge is
   * used (a challenge is good for one passkey only). */
  let run: Pick<Prepared, 'mode' | 'gift'> | null = null
  let preparing: Promise<void> | null = null
  let passkey: CreatedPasskey | null = null
  let account: OpenedAccount | null = null
  let deposit: PreparedDeposit | null = null
  let runId = 0
  let stopTimer: (() => void) | null = null
  let stopLimit: (() => void) | null = null
  /** Whether the bar shows the opening wait now. */
  let barWaiting = false
  /** An account is being opened (any mode), not yet answered. */
  let accountOpening = false
  const listeners = new Set<Listener>()

  const set = (next: View) => {
    view = next
    listeners.forEach((listener) => listener())
  }
  const failureOf = (error: unknown): NewcomerFailure =>
    error instanceof NewcomerError ? error.kind : 'failed'
  const tipId = () => `first-tip-${runId}`

  /** The bar: the tip is taken, the account is opening. */
  const barOpening = (detail: string = words.opening) => {
    if (!intent) return
    barWaiting = true
    firstTipWriter.set({
      phase: 'opening',
      id: tipId(),
      articleId: intent.articleId,
      passage: intent.passage,
      amount: intent.amount,
      detail,
    })
  }
  /** The overall end: no answer in FLOW_LIMIT_MS, the tip is not sent. */
  const limitAfter = () => {
    stopLimit?.()
    stopLimit = after(FLOW_LIMIT_MS, () => {
      if (!barWaiting) return
      runId += 1
      barRefused()
      lock.release()
      set(
        account
          ? { name: 'refused', reason: 'network' }
          : { name: 'account-failed' }
      )
      if (intent) ui.open(intent)
    })
  }
  const barSlowAfter = (ms: number) => {
    stopTimer?.()
    stopTimer = after(ms, () => {
      if (barWaiting) barOpening(words.slow)
    })
  }
  const barRefused = () => {
    stopTimer?.()
    stopLimit?.()
    barWaiting = false
    if (!intent) return
    firstTipWriter.set({
      phase: 'refused',
      id: tipId(),
      articleId: intent.articleId,
    })
  }
  const barReady = () => {
    stopTimer?.()
    stopLimit?.()
    barWaiting = false
    if (!intent) return
    mark('qt:first-tip:ready')
    firstTipWriter.set({
      phase: 'ready',
      id: tipId(),
      articleId: intent.articleId,
      passage: intent.passage,
      amount: intent.amount,
    })
  }

  const prepare = (): Promise<void> => {
    if (prepared) return Promise.resolve()
    preparing ??= services
      .prepare()
      .then((answer) => {
        prepared = answer
      })
      .finally(() => {
        preparing = null
      })
    return preparing
  }

  /** The start sheet, or what stands in for it before the press. */
  const showStart = (note: StartNote | null) => {
    if (prepared?.mode === 'none') {
      set({ name: 'no-gift' })
      return
    }
    set({ name: 'start', note })
  }

  /** A tip is between its press and the bar: its intent is fixed. */
  const inFlight = () =>
    view.name === 'prompting' ||
    view.name === 'away' ||
    view.name === 'still-opening' ||
    (view.name === 'have' && view.approving)

  const openTheAccount = async () => {
    if (account) return account
    accountOpening = true
    try {
      account = await services.openAccount(passkey!)
      return account
    } finally {
      accountOpening = false
    }
  }
  /** This browser's key; a failure here is the browser's, not the
   * network's (some private windows keep nothing). */
  const keyOrRefuse = async (address: string) => {
    try {
      return await services.deviceKey(address)
    } catch {
      throw new NewcomerError('failed', 'device')
    }
  }
  const refusalOf = (error: unknown): Refusal =>
    error instanceof NewcomerError && error.cause === 'device'
      ? 'device'
      : 'network'

  /** After the passkey (one prompt): the account, then the gift. */
  const runGrant = async (id: number) => {
    try {
      const opened = await openTheAccount()
      if (id !== runId) return
      const key = await keyOrRefuse(opened.address)
      if (id !== runId) return
      let gift = await services.grantGift({
        address: opened.address,
        devicePublicKey: key.publicKey,
      })
      // Sent, not yet confirmed: the bar keeps waiting, and the grant is
      // asked again until it answers or the overall limit ends the wait.
      while (gift.ok === 'pending') {
        if (id !== runId) return
        if (barWaiting) barOpening(words.slow)
        await new Promise<void>((resolve) => after(PENDING_RETRY_MS, resolve))
        if (id !== runId) return
        gift = await services.grantGift({
          address: opened.address,
          devicePublicKey: key.publicKey,
        })
      }
      if (id !== runId) return
      lock.release()
      if (gift.ok === true) {
        // This browser now holds the practice money's key.
        giftMark.set()
        firstTipWriter.setResumable(false)
        barReady()
        return
      }
      barRefused()
      set({ name: 'refused', reason: gift.reason })
      ui.open(intent!)
    } catch (error) {
      if (id !== runId) return
      barRefused()
      if (account) {
        // Signed in; the gift had no answer, or this browser kept no key.
        lock.release()
        set({ name: 'refused', reason: refusalOf(error) })
      } else {
        lock.release()
        set({ name: 'account-failed' })
      }
      ui.open(intent!)
    }
  }

  /** After the passkey (two prompts): the account, the gift on its way,
   * and the second approval prepared while the reader reads. */
  const runTwoStep = async (id: number) => {
    stopTimer?.()
    stopTimer = after(SLOWER_AFTER_MS, () => {
      if (view.name === 'have' && !view.ready) set({ ...view, slow: true })
    })
    try {
      const opened = await openTheAccount()
      if (id !== runId) return
      const key = await keyOrRefuse(opened.address)
      if (id !== runId) return
      deposit ??= await services.prepareDeposit({
        address: opened.address,
        devicePublicKey: key.publicKey,
      })
      if (id !== runId) return
      stopTimer?.()
      mark('qt:first-tip:deposit-ready')
      if (view.name === 'have')
        set({ name: 'have', ready: true, slow: false, approving: false })
    } catch (error) {
      if (id !== runId) return
      stopTimer?.()
      lock.release()
      // The account opened: what failed is the gift or the key, and the
      // words say that, never that the account did not open.
      set(
        account
          ? { name: 'refused', reason: refusalOf(error) }
          : { name: 'account-failed' }
      )
    }
  }

  return {
    get: () => view,
    subscribe(listener: Listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    intent: () => intent,
    /** What the sheet shows for this press: the tip under way, if one
     * is, else this press. The same intent is the one sent. */
    shown: (next: TipIntent): TipIntent =>
      inFlight() && intent ? intent : next,
    prepared: () => prepared,
    /** What the sheet shows: the run under way, else what was prepared. */
    offer: (): Pick<Prepared, 'mode' | 'gift'> | null => run ?? prepared,

    /**
     * Follows the live answer "a first tip with a passkey is available".
     * Only a sheet waiting for its first press changes: the start sheet
     * becomes the other ways in, and back. Returns the way to stop.
     */
    watch(): () => void {
      if (!services.watchAvailable) return () => {}
      return services.watchAvailable((available) => {
        if (!prepared || passkey) return
        if (available && prepared.mode === 'none') {
          prepared = { ...prepared, mode: 'grant' }
          if (view.name === 'no-gift') showStart(null)
        } else if (!available && prepared.mode !== 'none') {
          prepared = { ...prepared, mode: 'none' }
          if (view.name === 'start') showStart(null)
        }
      })
    },

    /** The sheet opened with this intent. */
    open(next: TipIntent) {
      // A first tip that finished (handed to the bar, nothing left to
      // resume): a later signed-out press starts afresh, with a new
      // account, never on the old one's state.
      if (
        passkey &&
        view.name === 'away' &&
        !accountOpening &&
        firstTip.get().phase === 'idle' &&
        !firstTip.resumable()
      ) {
        passkey = null
        account = null
        deposit = null
        run = null
        runId += 1
        view = { name: 'preparing' }
      }
      // A tip under way keeps the line and amount captured at its press;
      // otherwise this press is the one the sheet shows and sends.
      if (!inFlight()) intent = next
      if (passkey) {
        if (view.name === 'away') {
          // A press elsewhere while this page's first tip opens.
          if (accountOpening || firstTipUnderWay())
            set({ name: 'still-opening' })
          return
        }
        // An account was started: show where it stopped.
        if (deposit && view.name !== 'have')
          set({ name: 'have', ready: true, slow: false, approving: false })
        return
      }
      const support = services.support()
      if (support !== 'yes') {
        set({ name: 'unsupported', why: support })
        return
      }
      if (prepared) {
        showStart(view.name === 'start' ? view.note : null)
        return
      }
      set({ name: 'preparing' })
      prepare().then(
        () => showStart(null),
        () => set({ name: 'start', note: 'offline' })
      )
    },

    /** The most a first tip can be: the smaller of the per-tip limit and
     * the gift, both from the server's answer. Null until it answers, or
     * with no practice money. */
    firstTipLimit: (): Prepared['gift'] | null => {
      const offer = prepared
      if (!offer || offer.mode === 'none') return null
      return offer.perTip.cents < offer.gift.cents ? offer.perTip : offer.gift
    },

    /** Whether the primary can create a passkey now. */
    canCreate: () => Boolean(prepared) && view.name === 'start',

    /**
     * The primary on the start sheet. Call it from the tap handler,
     * directly: it calls the system prompt before anything is awaited.
     */
    create() {
      if (view.name !== 'start') return
      if (!prepared) {
        // Offline at open: this press asks again; no prompt without it.
        set({ name: 'preparing' })
        prepare().then(
          () => showStart(null),
          () => set({ name: 'start', note: 'offline' })
        )
        return
      }
      // Never send more than a first tip can be (the sheet says so and
      // offers no primary; this is the guard behind it).
      if (
        intent &&
        prepared.mode !== 'none' &&
        intent.amount.cents >
          Math.min(prepared.gift.cents, prepared.perTip.cents)
      )
        return
      if (!lock.take()) {
        set({ name: 'other-tab' })
        return
      }
      const { mode, gift } = prepared
      mark('qt:first-tip:press')
      // The system prompt: first, with nothing awaited before it.
      const making = services.createPasskey(prepared.create)
      set({ name: 'prompting' })
      making.then(
        (created) => {
          passkey = created
          run = { mode, gift }
          // Its challenge is used: the next account needs a new one.
          prepared = null
          mark('qt:first-tip:passkey')
          runId += 1
          if (mode === 'grant') {
            set({ name: 'away' })
            barOpening()
            barSlowAfter(SLOW_AFTER_MS)
            limitAfter()
            ui.close()
            void runGrant(runId)
          } else if (mode === 'two-step') {
            set({ name: 'have', ready: false, slow: false, approving: false })
            void runTwoStep(runId)
          }
        },
        (error) => {
          lock.release()
          const kind = failureOf(error)
          if (kind === 'unsupported') {
            set({ name: 'unsupported', why: 'no' })
            return
          }
          if (kind === 'second-tab') {
            set({ name: 'other-tab' })
            return
          }
          if (kind === 'expired') {
            // The challenge ran out while the sheet stood open: a new one,
            // and the reader presses again.
            prepared = null
            void prepare().catch(() => {})
          }
          const note: StartNote =
            kind === 'cancelled' || kind === 'expired'
              ? 'cancelled'
              : kind === 'exists'
                ? 'exists'
                : kind === 'network'
                  ? 'offline'
                  : 'failed'
          showStart(note)
        }
      )
    },

    /**
     * The two-step path's "Tip this line $1": the second prompt. Call it
     * from the tap handler, directly.
     */
    approve() {
      if (view.name !== 'have' || !view.ready || view.approving || !deposit)
        return
      const signing = services.approveDeposit(deposit)
      set({ ...view, approving: true })
      signing.then(
        (signed: SignedDeposit) => {
          mark('qt:first-tip:approved')
          runId += 1
          const id = runId
          set({ name: 'away' })
          barOpening()
          barSlowAfter(SLOW_AFTER_MS)
          limitAfter()
          ui.close()
          services.submitDeposit(signed).then(
            () => {
              if (id !== runId) return
              lock.release()
              deposit = null
              firstTipWriter.setResumable(false)
              barReady()
            },
            () => {
              if (id !== runId) return
              // The approval did not land: nothing moved and nothing was
              // sent. A fresh request is prepared for the next press.
              lock.release()
              deposit = null
              barRefused()
              set({ name: 'refused', reason: 'network' })
              ui.open(intent!)
            }
          )
        },
        (error) => {
          if (view.name !== 'have') return
          set({ ...view, approving: false })
          if (failureOf(error) === 'cancelled' && run)
            ui.toast({
              title: words.nothingSentTitle,
              body: words.giftWaits(run.gift.short ?? run.gift.display),
            })
        }
      )
    },

    /**
     * A signed-in press whose practice money's key was refused here (spent,
     * or today's is out): the same refusal as a first tip's, with its way
     * on. Nothing of a first tip under way is touched.
     */
    refusedHere(next: TipIntent, reason: Exclude<Refusal, 'network'>) {
      if (inFlight()) return
      intent = next
      set({ name: 'refused', reason })
    },

    /** "Try again" after the account or the gift did not come through. */
    retry() {
      if (view.name !== 'account-failed' && view.name !== 'refused') return
      if (!passkey) return
      if (!lock.take()) {
        set({ name: 'other-tab' })
        return
      }
      runId += 1
      if (run?.mode === 'two-step' && !deposit) {
        set({ name: 'have', ready: false, slow: false, approving: false })
        void runTwoStep(runId)
        return
      }
      set({ name: 'away' })
      barOpening()
      barSlowAfter(SLOW_AFTER_MS)
      limitAfter()
      ui.close()
      void runGrant(runId)
    },

    /** "Not now", or the sheet closed by the reader. */
    dismiss() {
      if (view.name === 'have' && run) {
        // The two-step path stopped before its approval (the account may
        // still be opening): the next tip press brings this screen back.
        firstTipWriter.setResumable(true)
        lock.release()
        ui.toast(
          deposit
            ? {
                title: words.nothingSentTitle,
                body: words.giftWaitsLater(run.gift.short ?? run.gift.display),
              }
            : { title: words.nothingSentTitle }
        )
      }
      if (view.name === 'still-opening') set({ name: 'away' })
      if (view.name === 'refused' || view.name === 'account-failed') {
        firstTipWriter.set({ phase: 'idle' })
      }
    },
  }
}

export type Flow = ReturnType<typeof createFlow>
