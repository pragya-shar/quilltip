import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import './fixture.css'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { AppShell } from '../../../shell/AppShell'
import { SheetHost } from '../../../shell/SheetHost'
import { Dock } from '../../../shell/Dock'
import {
  BalanceSourceContext,
  type BalanceReading,
} from '../../../shell/balance'
import { sheetStack } from '../../../shell/sheetStack'
import { openSignIn } from '../../../shell/signIn'
import {
  READY_WAIT_MS,
  firstTip,
  firstTipUnderWay,
  openFirstTip,
  openThisPhone,
  tipFromPracticeHere,
  useFirstTip,
} from '../../../shell/firstTip'
// (the caption hides its figure until the first tip settles, as the
// shell's balance does)
import { tipIntent } from '../../../lib/auth/intent'
import { installNewcomerServices } from '../../../components/newcomer/services'
import { Heading } from '../../../system/components/Heading'
import { PassageMark } from '../../../system/components/PassageMark'
import { Prose } from '../../../system/components/Prose'
import { TipControl } from '../../../system/components/TipControl'
import type { TipControlPhase } from '../../../system/money/tip'
import type { MoneyValue } from '../../../system/money/figure'
import { fixtureServices } from './services'
import { payingPot, session, useSession } from './session'

// A newcomer's first tip on fixture services, with no backend: what
// e2e/newcomer.spec.ts drives. The article and its tip bar here stand in
// for the article view (PR 601) and follow the seam agreed with it
// (shell/firstTip.ts): a signed-out tip press calls openFirstTip; while
// the account opens, the bar shows "Sending $1" with the wait's words
// and the line its band; on `ready` the bar sends the tip once through
// its own controller and the line floods on acceptance.
//   ?acceptMs=  the fixture server's time to accept a tip (default 450)
//   ?timing=1   shows the first tip's timing marks on the page (for a
//               walk on a phone, where no script can read them)
//   (and the services' own parameters, ./services.ts)

const params = new URLSearchParams(location.search)
installNewcomerServices(fixtureServices)
// The other tab finishing its account, for the second-tab test.
;(window as unknown as { __fixtureSignIn: () => void }).__fixtureSignIn = () =>
  session.signIn()
firstTip.setEnabled(params.get('path') !== 'off')

const ARTICLE = 'a-ledger'
// ?data=worst (dev only, this fixture): the worst realistic values at the
// data boundary. ?writer=rtl: a right-to-left name. ?writer=unbroken: a
// name with no space in it. ?writer=emoji: a name that starts with one.
const worst = params.get('data') === 'worst'
const WRITERS: Record<string, string> = {
  rtl: 'محمد بن عبد الرحمن الحسيني',
  unbroken: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
  emoji: '🌿 Mara Ito',
}
const WRITER =
  WRITERS[params.get('writer') ?? ''] ??
  (worst
    ? // 120 characters: the sign-in intent's limit for a name.
      'Aleksandra Wiśniewska-Kowalczyk, for the Northwind Industries Holdings reading circle and its long-running weekly letter'
    : 'Tomás Reyes')
const ONE: MoneyValue = { cents: 100, display: '$1.00', short: '$1' }
const AMOUNTS: MoneyValue[] = [
  ...(worst
    ? // The largest amount an intent carries: 5000 cents.
      [{ cents: 5000, display: '$50.00', short: '$50' }]
    : []),
  ONE,
  { cents: 200, display: '$2.00', short: '$2' },
  { cents: 500, display: '$5.00', short: '$5' },
]
const LINES = [
  'My grandmother kept a ledger in the drawer under the bread.',
  'It was not a budget.',
  'There were no columns for rent or groceries, and the totals never added up to anything.',
  'She set down each coin she gave, the name by it, in ink.',
  params.get('long') === '1' || worst
    ? // 300 characters, one sentence: what a seeded article can hold.
      'You cannot write a person next to a tap at a gate, not the woman who kept the key on a string round her neck, not the boy who opened it for the cows every evening at six, not the dog that slept across the threshold all winter and would not move for anyone but her, and not the rain that came each March.'
    : 'You cannot write a person next to a tap at a gate.',
  'What I miss is not the bookkeeping.',
  'It is the line.',
  'The single sentence that says: this went to someone, and here is why.',
]
const acceptMs = Number(params.get('acceptMs') ?? 450)
/** The band's length while the account opens: the expected wait. */
const OPENING_BAND_MS = 5500

const dollars = (cents: number): MoneyValue => ({
  cents,
  display: `$${(cents / 100).toFixed(2)}`,
  converted: true,
})

const noFirstTip = () => false
function useFixtureBalance(): BalanceReading {
  const s = useSession()
  // As the live source (shell/liveBalance.ts): no figure while a first
  // tip is on its way.
  const holding = useSyncExternalStore(
    firstTip.subscribe,
    firstTipUnderWay,
    noFirstTip
  )
  if (holding && s.auth === 'signed-in')
    return { auth: 'signed-in', available: null, status: 'loading' }
  return s.auth === 'signed-in'
    ? { auth: 'signed-in', available: dollars(s.balanceCents), status: 'ready' }
    : { auth: 'signed-out', available: null, status: 'ready' }
}

type Peek = { first: boolean; note: string | null } | null

function Article() {
  const s = useSession()
  const [chosen, setChosen] = useState<number | null>(null)
  const [tipped, setTipped] = useState<number[]>([])
  const [fresh, setFresh] = useState<number | null>(null)
  const [sending, setSending] = useState<number | null>(null)
  const [phase, setPhase] = useState<TipControlPhase>({ phase: 'idle' })
  const [amount, setAmount] = useState<MoneyValue>(ONE)
  const [count, setCount] = useState(132)
  const [peek, setPeek] = useState<Peek>(null)
  /** Add money's quick tips set-up, as opened (a stand-in). */
  const [quickTips, setQuickTips] = useState<string | null>(null)
  const [firstSending, setFirstSending] = useState<number | null>(null)
  /** "$1 was not sent.", said once in the alert region when a first tip
   * stops (refused, dropped or timed out), with the tip button back. */
  const [notSent, setNotSent] = useState('')
  /** What the bar's status region says, once per change. */
  const [said, setSaid] = useState('')
  const first = useFirstTip(ARTICLE)
  const signedIn = s.auth === 'signed-in'
  /** The line the opening tip was pressed on. */
  const openingLine =
    first.phase === 'opening' || first.phase === 'ready'
      ? LINES.findIndex((l) => l === first.passage?.text)
      : -1

  /** The fixture server: accepts a tip after `acceptMs`. */
  const send = (
    line: number | null,
    value: MoneyValue,
    firstId: string | null = null,
    firstNote: string | null = null
  ) => {
    setNotSent('')
    setSending(line)
    setPhase({ phase: 'sending', amount: value })
    window.setTimeout(() => {
      // Acceptance: every sign of it on one frame.
      session.spend(value.cents)
      setCount((c) => c + 1)
      setPhase({ phase: 'sent', amount: value })
      setSending(null)
      if (line !== null) {
        setTipped((t) => [...t, line])
        setFresh(line)
      }
      setPeek({ first: firstId !== null, note: firstNote })
      setSaid(`Sent ${value.short ?? value.display} to ${WRITER}`)
      if (firstId) {
        // Accepted: the figures may move now (they did, on this frame).
        firstTip.settled(firstId)
        setFirstSending(null)
      }
      performance.mark('qt:first-tip:sent')
      if (params.get('timing') === '1') window.setTimeout(showTiming, 50)
      window.setTimeout(() => setPhase({ phase: 'idle' }), 1600)
    }, acceptMs)
  }

  // `ready`: the bar sends exactly this tip once, then says so.
  const handed = useRef<string | null>(null)
  useEffect(() => {
    if (first.phase !== 'ready' || handed.current === first.id) return
    if (!signedIn) {
      const drop = window.setTimeout(() => {
        // Never sent: the bar says so in its own words.
        firstTip.dropped(first.id)
        setNotSent(
          `${first.amount.short ?? first.amount.display} was not sent.`
        )
      }, READY_WAIT_MS)
      return () => window.clearTimeout(drop)
    }
    handed.current = first.id
    const found = first.passage
      ? LINES.findIndex((l) => l === first.passage!.text)
      : -1
    const line = found === -1 ? null : found
    // Exactly what the press stated: its amount and its line.
    const value: MoneyValue = {
      cents: first.amount.cents,
      display: first.amount.display,
      short: first.amount.short,
    }
    firstTip.handed(first.id)
    setFirstSending(line)
    send(line, value, first.id, first.note ?? null)
  }, [first, signedIn])

  // A first tip refused (or timed out): the bar says so, once.
  const refusedAmount = useRef<string | null>(null)
  useEffect(() => {
    if (first.phase === 'opening' || first.phase === 'ready')
      refusedAmount.current = first.amount.short ?? first.amount.display
    if (first.phase === 'refused' && refusedAmount.current)
      setNotSent(`${refusedAmount.current} was not sent.`)
  }, [first])

  // The wait is said once, and focus goes to the bar's status.
  const opening = first.phase === 'opening'
  useEffect(() => {
    if (!opening) return
    setSaid(`${first.phase === 'opening' ? first.detail : ''}`)
    const status = document.querySelector<HTMLElement>('.qt-tip [data-status]')
    status?.focus({ preventScroll: true })
    // Once per opening, not per word change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening])

  useEffect(() => {
    if (!peek) return
    const hide = window.setTimeout(() => setPeek(null), 6000)
    return () => window.clearTimeout(hide)
  }, [peek])

  const press = (value: MoneyValue) => {
    const text = chosen === null ? undefined : LINES[chosen]
    const passage =
      chosen === null || text === undefined
        ? null
        : {
            text,
            startOffset: chosen * 100,
            endOffset: chosen * 100 + text.length,
          }
    const intentFor = () =>
      tipIntent({
        path: location.pathname,
        articleId: ARTICLE,
        passage,
        amount: {
          cents: value.cents,
          display: value.display,
          short: value.short,
        },
        writer: WRITER,
      })
    // Signed in on a phone that cannot tip the pot that covers this press
    // (the shell's balance gives both pots and whether each key is live
    // here; the bar decides before any press).
    const built = intentFor()
    if (built && signedIn && !payingPot(s, value.cents)) {
      const practice = s.practiceCents >= value.cents
      // Practice money, a new phone: its key with no prompt; this press
      // sends.
      if (practice && s.giftKey === 'none' && tipFromPracticeHere(built)) return
      // Practice money whose key here ended: renewal, which never sends.
      // A renewal after it ended on Fri 4 Dec lasts to Fri 11 Dec.
      if (practice && s.giftKey === 'expired') {
        openThisPhone({
          intent: built,
          practice: dollars(s.practiceCents),
          until: Date.UTC(2026, 11, 11, 12),
          ended: Date.UTC(2026, 11, 4, 12),
        })
        return
      }
      // Money the reader added, a new phone: the bar reads "Set up to tip
      // $1" and opens Add money's quick tips set-up (a stand-in here); it
      // never sends, and the tip keeps its own press.
      if (s.ownCents >= value.cents && s.ownKey === 'none') {
        setQuickTips(value.short ?? value.display)
        return
      }
    }
    if (!signedIn || firstTip.resumable()) {
      const intent = tipIntent({
        path: location.pathname,
        articleId: ARTICLE,
        passage,
        amount: {
          cents: value.cents,
          display: value.display,
          short: value.short,
        },
        writer: WRITER,
      })
      if (openFirstTip(intent)) return
      if (!signedIn) {
        openSignIn(intent)
        return
      }
    }
    if (s.balanceCents < value.cents) {
      setPhase({
        phase: 'needs-funds',
        amount: value,
        available: dollars(s.balanceCents),
      })
      return
    }
    send(chosen, value)
  }

  // The bar's state: the first tip, taken and not sent, while it opens.
  const shown: TipControlPhase =
    first.phase === 'opening'
      ? {
          phase: 'other',
          words: 'Sending',
          amount: {
            cents: first.amount.cents,
            display: first.amount.display,
            short: first.amount.short,
          },
          busy: true,
          detail: first.detail,
        }
      : signedIn &&
          s.giftKey === 'expired' &&
          s.practiceCents >= amount.cents &&
          phase.phase === 'idle'
        ? { phase: 'other', words: 'Renew to tip', amount, busy: false }
        : signedIn &&
            s.practiceCents < amount.cents &&
            s.ownCents >= amount.cents &&
            s.ownKey === 'none' &&
            phase.phase === 'idle'
          ? { phase: 'other', words: 'Set up to tip', amount, busy: false }
          : signedIn &&
              phase.phase === 'idle' &&
              s.balanceCents < amount.cents &&
              tipped.length > 0
            ? {
                phase: 'needs-funds',
                amount,
                available: dollars(s.balanceCents),
              }
            : phase

  return (
    <article className="qt-page qt-newcomer-fixture" data-width="read">
      <Heading level={1} variant="display">
        What my grandmother’s ledger taught me about money
      </Heading>
      <Prose leadIn>
        {[0, 3, 6].map((start) => (
          <p key={start}>
            {LINES.slice(start, start + 3).map((line, i) => {
              const index = start + i
              const mine = tipped.includes(index)
              const holding = index === openingLine || index === sending
              // The chosen underline stays for the whole wait.
              const states = holding
                ? (['chosen', 'holding'] as const)
                : mine
                  ? (['mine'] as const)
                  : index === chosen
                    ? (['chosen'] as const)
                    : null
              return (
                <span key={index}>
                  {/* Stands in for the article view's own way of choosing a
                      line (a tap on it); the keyboard way is the article
                      view's and is not part of this fixture. */}
                  {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
                  <span
                    data-line={index}
                    onClick={() => setChosen(index === chosen ? null : index)}
                  >
                    {states ? (
                      <PassageMark
                        state={states}
                        fresh={mine && fresh === index}
                        bandMs={
                          index === openingLine || index === firstSending
                            ? OPENING_BAND_MS
                            : acceptMs
                        }
                      >
                        {line}
                      </PassageMark>
                    ) : (
                      line
                    )}
                  </span>{' '}
                </span>
              )
            })}
          </p>
        ))}
      </Prose>
      {peek ? (
        <div className="qt-newcomer-fixture__peek" role="status">
          <p>
            <strong>You tipped Tomás $1</strong>
          </p>
          <p>
            {peek.first
              ? 'Your first tip. Supporter #89, private to you.'
              : 'Supporter #89, private to you.'}
          </p>
          {peek.note ? <p>{peek.note}</p> : null}
          <button type="button" className="qt-button" data-variant="secondary">
            Receipt
          </button>
        </div>
      ) : null}
      {quickTips ? (
        <p data-fixture="quick-tips">
          Quick tips set-up stand-in (tip {quickTips})
        </p>
      ) : null}
      <Dock className="qt-newcomer-fixture__dock">
        <span className="qt-newcomer-fixture__caption" data-fixture="caption">
          {count} tips
          {signedIn && first.phase === 'idle'
            ? ` · ≈ ${dollars(s.balanceCents).display} ready to tip`
            : ''}
        </span>
        <span className="qt-visually-hidden" role="status">
          {said}
        </span>
        <p className="qt-newcomer-fixture__not-sent" role="alert">
          {notSent}
        </p>
        <TipControl
          state={shown}
          amount={amount}
          amounts={AMOUNTS}
          onAmountChange={(cents) =>
            setAmount(AMOUNTS.find((a) => a.cents === cents) ?? ONE)
          }
          onTip={press}
          onAddMoney={() => sheetStack.open('add-money', { need: amount })}
          onNotNow={() => setPhase({ phase: 'idle' })}
          recipient={WRITER}
          target={chosen === null ? 'article' : 'passage'}
          onClearTarget={() => setChosen(null)}
        />
      </Dock>
    </article>
  )
}

/** The first tip's marks as seconds from the press, on the page. */
function showTiming() {
  const at = (name: string) =>
    performance.getEntriesByName(name, 'mark')[0]?.startTime ?? null
  const press = at('qt:first-tip:press')
  if (press === null) return
  const parts = (['passkey', 'ready', 'sent'] as const).map((name) => {
    const t = at(`qt:first-tip:${name}`)
    return `${name} ${t === null ? '-' : ((t - press) / 1000).toFixed(2)} s`
  })
  let box = document.getElementById('fixture-timing')
  if (!box) {
    box = document.createElement('pre')
    box.id = 'fixture-timing'
    box.style.cssText =
      'position:fixed;top:60px;left:8px;right:8px;z-index:9999;margin:0;padding:6px 8px;font:12px ui-monospace,monospace;white-space:pre-wrap;background:#fff;color:#000;border:1px solid #000'
    document.body.append(box)
  }
  box.textContent = `from the press: ${parts.join(' · ')}`
}

createRoot(document.getElementById('root')!).render(
  <BalanceSourceContext.Provider value={useFixtureBalance}>
    <AppShell
      beside={
        <>
          <SheetHost />
          <ToastRegion />
        </>
      }
    >
      <Article />
    </AppShell>
  </BalanceSourceContext.Provider>
)
