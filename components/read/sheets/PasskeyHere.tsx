'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@/system/components/Button'
import { TextLink } from '@/system/components/TextLink'
import type {
  Flow,
  StartNote,
  TipIntent,
  View,
} from '@/components/newcomer/flow'
import type { Offer } from '@/components/newcomer/services'
import { words } from '@/components/newcomer/words'
import { SAVED_TIP_DAYS, savedWords } from '@/shell/savedTipWords'
import { useBalanceReading } from '@/shell/balance'
import type { PendingLine } from '@/lib/walletTip/pending'
import { WORDS } from '@/lib/walletTip/words'
import type { WithoutWallet } from '../walletTip'

/** What the wallet tip sheet shows: the passkey's tip is bound to it. */
export type Shown = {
  articleId: string
  amountCents: number
  line: PendingLine | null
}

type Options = {
  anchor?: string | null
  articleTitle?: string
  payTo?: string | null
}
type Here =
  | { status: 'loading' }
  | { status: 'none' }
  | {
      status: 'ready'
      flow: Flow
      intent: TipIntent
      options: Options
    }

/** How long the first tip's start may take to arrive; then it is not offered. */
const START_LIMIT_MS = 10_000

const IDLE: View = { name: 'preparing' }
const noFlow = () => () => {}
const idle = () => IDLE

/** What a press here can end in before a passkey is made, said here in
 * place of the button: nothing was sent, and no passkey is asked again. */
const STOPPED: Partial<Record<View['name'], string>> = {
  unsupported: `${words.oldLead} Nothing was sent.`,
  'other-tab': `${words.otherTabLead}${words.otherTabRest}`,
  'network-full': words.networkFull,
}

/** Where the flow's views fall here: those the help shows ("start" with
 * its press and prompt), and any other, for which it offers no passkey.
 * Once the passkey is made the flow's own sheet says anything that stops
 * the tip (components/newcomer/flow.ts opens it). */
const SHOWN = new Set<View['name']>(['preparing', 'start', 'prompting', 'away'])

/** The amount as a button states it ("$1"). */
const short = (amount: { display: string; short?: string }) =>
  amount.short ?? amount.display

/** The tip the press would send is the one this sheet shows. */
function bound(intent: TipIntent, shown: Shown): boolean {
  if (intent.articleId !== shown.articleId) return false
  if (intent.amount.cents !== shown.amountCents) return false
  const a = intent.passage
  const b = shown.line
  if (!a || !b) return a === b
  return (
    a.text === b.text &&
    a.startOffset === b.startOffset &&
    a.endOffset === b.endOffset
  )
}

function noteWords(note: StartNote): string {
  switch (note) {
    case 'cancelled':
      return WORDS.passkeyCancelled
    case 'failed':
      return words.createFailed
    case 'exists':
      return words.exists
    case 'not-started':
      return words.notStarted
    case 'page-retired':
      return words.pageRetired
    case 'signed-in':
      return words.signedIn
    case 'storage':
      return words.storage
    case 'tap-again':
      return words.tapAgain
    case 'lost':
      return words.lost
    case 'timed-out':
      return words.timedOut
    case 'busy-network':
      return words.busy.network
    case 'busy-requests':
      return words.busy.requests
    case 'busy-shared':
      return words.busy.shared
    case 'offline':
      return words.offline
  }
}

/**
 * The tip without a wallet, in the wallet tip sheet's "No wallet yet": the
 * first tip's own start, shown here, so one press makes the passkey and
 * sends this tip. The tip bar's own first-tip press builds the tip
 * (`withoutWallet.start`); its opening is taken here instead of the
 * first-tip sheet (shell/firstTipBar.ts `startFirstTipHere`), and the
 * page's first-tip flow prepares the passkey while the sheet shows, so the
 * press calls the system prompt at once. Offered only when that tip is the
 * one this sheet shows (article, line and amount). Once the passkey is
 * made the sheet closes and the bar carries the tip; a closed prompt, or
 * anything else that stops the press before a passkey, is said here.
 *
 * While the system's prompt is up the help says so (`onPrompt`), so no
 * wallet starts a second tip meanwhile; the help closing closes the
 * prompt. Signed in meanwhile (another tab): nothing is offered, as the
 * first-tip sheet closes then.
 */
export function PasskeyHere({
  withoutWallet,
  shown,
  disabled,
  close,
  onPrompt,
}: {
  withoutWallet: WithoutWallet
  shown: Shown
  disabled: boolean
  close: () => void
  /** Whether the system's passkey prompt is up. */
  onPrompt?: (up: boolean) => void
}) {
  const [here, setHere] = useState<Here>({ status: 'loading' })
  const pressed = useRef(false)
  const { auth } = useBalanceReading()
  const signedIn = auth === 'signed-in'

  useEffect(() => {
    let alive = true
    let letGo = () => {}
    const none = () => alive && setHere({ status: 'none' })
    const limit = setTimeout(() => {
      letGo()
      none()
    }, START_LIMIT_MS)
    Promise.all([
      import('@/shell/firstTipBar'),
      import('@/components/newcomer/services'),
      import('@/components/newcomer/pageFlow'),
      // What the bar's press loads before it opens a first tip: loaded
      // first, so its press cannot fall back to sign-in.
      import('@/components/read/firstTipParts'),
      import('@/components/read/signInPress'),
    ])
      .then(([bar, services, page]) => {
        if (!alive) return
        if (!bar.firstTipStartable()) {
          clearTimeout(limit)
          none()
          return
        }
        letGo = bar.startFirstTipHere((intent, options) => {
          clearTimeout(limit)
          if (!alive || !bound(intent, shown)) return none()
          services.newcomerServices().then(
            (live) => {
              if (!alive) return
              if (live.support() !== 'yes') return none()
              setHere({
                status: 'ready',
                flow: page.pageFlow(live),
                intent,
                options,
              })
            },
            () => none()
          )
        })
        withoutWallet.start()
      })
      .catch(() => {
        clearTimeout(limit)
        none()
      })
    return () => {
      alive = false
      clearTimeout(limit)
      letGo()
    }
    // One start per showing of the help.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const flow = here.status === 'ready' ? here.flow : null
  const view = useSyncExternalStore(
    flow ? flow.subscribe : noFlow,
    flow ? flow.get : idle,
    idle
  )

  // Shown: the flow prepares this tip's passkey, as the first-tip sheet's
  // opening does, and lets it go when this help closes.
  useEffect(() => {
    if (here.status !== 'ready') return
    const { flow, intent, options } = here
    flow.open(intent, {
      ...(options.articleTitle ? { articleTitle: options.articleTitle } : {}),
      ...(options.anchor ? { anchor: options.anchor } : {}),
      ...(options.payTo ? { payTo: options.payTo } : {}),
    })
    const token = {}
    flow.sheetShown(token)
    const stopWatch = flow.watch()
    return () => {
      stopWatch()
      // Closed with the system's prompt up: it closes too, and nothing is
      // sent from a sheet no longer shown.
      if (flow.get().name === 'prompting') flow.cancelPrompt()
      flow.dismiss(token)
    }
  }, [here])

  const prompting = view.name === 'prompting'
  useEffect(() => {
    onPrompt?.(prompting)
  }, [prompting, onPrompt])
  useEffect(() => () => onPrompt?.(false), [onPrompt])

  // Signed out meanwhile: a start the session's refusal made offers the
  // passkey again, as in the first-tip sheet.
  const signedOut = auth === 'signed-out'
  useEffect(() => {
    if (signedOut) flow?.sessionChanged()
  }, [signedOut, flow])

  // Signed in meanwhile, with no prompt up and no passkey made: the reader
  // has an account, so no first tip (and no second account) is offered.
  const settled = signedIn && !prompting && view.name !== 'away'
  useEffect(() => {
    if (settled)
      setHere((now) => (now.status === 'none' ? now : { status: 'none' }))
  }, [settled])

  // The passkey is made: the bar carries the tip from here. Also when the
  // prompt this help showed was asked for by another sheet's press (on
  // another line): that press's tip is the one sent, so this sheet, which
  // shows its own line, closes too.
  const before = useRef<View['name']>(view.name)
  useEffect(() => {
    const was = before.current
    before.current = view.name
    if (
      here.status === 'ready' &&
      view.name === 'away' &&
      (pressed.current || was === 'prompting')
    )
      close()
  }, [view, here, close])

  if (here.status === 'none' || settled) return null
  const ready = here.status === 'ready' ? here : null
  const tip = ready ? short(ready.intent.amount) : withoutWallet.amountDisplay
  const offer = ready?.flow.offer() ?? null
  const gift = offer && offer.mode !== 'none' ? short(offer.gift) : null
  // The network costs too much for a first gift now: the press saves the tip.
  const saves = offer?.mode === 'save'
  const limit = ready?.flow.firstTipLimit() ?? null
  const stopped = pressed.current ? STOPPED[view.name] : undefined
  if (ready && stopped)
    return (
      <div className="qt-add__passkey" data-wallet-help-start={view.name}>
        <p className="qt-add__note" role="status" data-wallet-help-note="">
          {stopped}
        </p>
      </div>
    )
  // Not offered here now: no practice money, no key this browser can
  // hold, another first tip under way, or more than a first tip can be.
  if (
    ready &&
    (!SHOWN.has(view.name) ||
      offer?.mode === 'none' ||
      (limit && ready.intent.amount.cents > limit.cents))
  )
    return null

  const note = view.name === 'start' ? view.note : null
  const slow = view.name === 'prompting' ? view.slow : undefined
  // Pressed only once its passkey is prepared: the flow holds an early
  // press for its own sheet only, so here the button waits for it.
  const waiting =
    !ready || view.name === 'preparing' || view.name === 'prompting'
  const pressable = Boolean(ready) && view.name === 'start'
  const offlineFirst =
    (note === 'offline' ||
      note === 'not-started' ||
      Boolean(note?.startsWith('busy-'))) &&
    !ready?.flow.prepared()
  // Until the offer is read, the sentence's place is held with its usual
  // words, unseen, so nothing moves when it comes.
  const notice =
    gift && saves
      ? savedWords.notice(tip, gift, (offer as Offer).days ?? SAVED_TIP_DAYS)
      : gift && ready
        ? ready.intent.amount.cents === offer?.gift.cents
          ? words.noticeAll(gift)
          : words.notice(gift, tip)
        : words.notice('$5', tip)
  const said =
    note === 'cancelled' && saves
      ? savedWords.cancelled
      : note
        ? noteWords(note)
        : slow === 'device'
          ? (saves ? savedWords : words).passkeyLook
          : slow === 'server'
            ? words.passkeyAnswered
            : ''

  // Signed in by the press, this one or the one before it: no passkey is
  // made here, and none is offered again until that session has gone. Once
  // the page reads it, this help is gone (`settled`) and the sheet's own tip
  // is the signed-in reader's.
  if (ready?.flow.signedInStart())
    return (
      <div className="qt-add__passkey" data-wallet-help-start={view.name}>
        <p className="qt-add__note" role="status" data-wallet-help-note="">
          {words.signedIn}
        </p>
      </div>
    )

  return (
    <div className="qt-add__passkey" data-wallet-help-start={view.name}>
      <p
        className="qt-add__body"
        aria-hidden={gift ? undefined : true}
        data-unread={gift ? undefined : ''}
      >
        {notice[0]}
        <strong>{notice[1]}</strong>
        {notice[2]}
      </p>
      {said ? (
        <p className="qt-add__note" role="status" data-wallet-help-note="">
          {said}
        </p>
      ) : null}
      {/* The first tip's own fine print (testnet, and the Terms), above the
          button: in view at the press, also in large text. Where the phone
          keeps the passkey, its own sheet says at the prompt. */}
      <p className="qt-add__fine">
        {words.fine}
        <TextLink href="/terms">{words.terms}</TextLink>.
      </p>
      <Button
        variant="primary"
        block
        loading={waiting && !disabled}
        disabled={disabled || !pressable}
        data-wallet-help-passkey=""
        // Straight to the system prompt: nothing awaited first.
        onClick={() => {
          if (!ready || !pressable || signedIn) return
          const { flow, intent, options } = ready
          // The tip the flow sends is the one this sheet shows: if another
          // opening took it meanwhile, this one is opened again first.
          const sends = flow.intent()
          if (!sends || !bound(sends, shown))
            flow.open(intent, {
              ...(options.articleTitle
                ? { articleTitle: options.articleTitle }
                : {}),
              ...(options.anchor ? { anchor: options.anchor } : {}),
              ...(options.payTo ? { payTo: options.payTo } : {}),
            })
          const now = flow.intent()
          if (!now || !bound(now, shown)) return
          pressed.current = true
          flow.create()
        }}
      >
        {offlineFirst
          ? words.tryAgain
          : view.name === 'prompting'
            ? words.waitingForPasskey
            : (saves ? savedWords : words).create(tip)}
      </Button>
      {slow === 'device' && ready ? (
        <Button variant="quiet" block onClick={ready.flow.cancelPrompt}>
          {words.cancel}
        </Button>
      ) : null}
    </div>
  )
}
