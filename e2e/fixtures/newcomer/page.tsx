import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import '../system/fixture.css'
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
import { firstTip, firstTipUnderWay } from '../../../shell/firstTip'
import {
  openFirstTip,
  renewPracticeKeyQuietly,
  tipFromPracticeHere,
  useFirstTip,
} from '../../../shell/firstTipBar'
// (the caption hides its figure until the first tip settles, as the
// shell's balance does)
import { tipIntent } from '../../../lib/auth/intent'
import { sendsFromPracticeHere } from '../../../components/read/practicePress'
import { installNewcomerServices } from '../../../components/newcomer/services'
import { Heading } from '../../../system/components/Heading'
import { PassageMark } from '../../../system/components/PassageMark'
import { Prose } from '../../../system/components/Prose'
import { TipControl } from '../../../system/components/TipControl'
import type { TipControlPhase } from '../../../system/money/tip'
import type { MoneyValue } from '../../../system/money/figure'
import { fixtureServices } from './services'
import { session, useSession } from './session'

// A newcomer's first tip on fixture services, with no backend: what
// e2e/newcomer.spec.ts drives. The article and its tip bar here stand in
// for the article view and use the first tip's seam (shell/firstTip.ts,
// shell/firstTipBar.ts): a signed-out tip press calls openFirstTip; while
// the account opens, the bar shows "Sending $1" with the wait's words
// and the line its band; on `ready` the bar sends the tip once through
// its own controller and the line floods on acceptance.
//   ?amount=most  the bar starts on the largest amount (with data=worst)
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
// The article's public count, as the backend labels it from the daily copy
// (shown from two contributors). A tip's acceptance never changes it.
const COUNT_LABEL = '132 tips'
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
/** A sentence of exactly this many characters, with its own last words. */
const ofLength = (characters: number) => {
  const end = ' and there, at last, the road came to its end.'
  const most = 'past the mill and the low wall and the field of beans, '
    .repeat(100)
    .slice(0, characters - end.length)
  // Two spaces would be drawn as one.
  return `${most.replace(/ $/, 's')}${end}`
}
// ?words=: the chosen words, for a sheet that must show them to their end.
// Each ends with words found nowhere else in it.
// The page is then as an article, with no bar of places. `?words=` with
// nothing after it: that page, with the usual line.
const WORDS: Record<string, string> = {
  // About 600 characters.
  longest: `${'She wrote the name of the river, the name of the road beside it, and the names of all who had walked there with her in the years before the bridge was built, '.repeat(3)}and when the last of them had gone home, and the lamp was out, and nobody was left to ask, she closed the book for good.`,
  // As long as a real sentence, chosen with one tap; and the most a tip takes.
  real: ofLength(1489),
  most: ofLength(5000),
  // The same first words as ?long=1, for the first three rows of a phone.
  twin: 'You cannot write a person next to a tap at a gate, not the woman who kept the key on a nail by the stove, not the boy who had never seen a cow, and not the dog that was gone before the first frost.',
  repeated: `${'And again she went down to the gate. '.repeat(14)}The last time, it was open.`,
  arabic: `${'كتبت اسم النهر واسم الطريق الذي بجانبه وأسماء كل من مشى هناك معها في السنوات التي سبقت بناء الجسر، '.repeat(4)}ثم أغلقت الدفتر إلى الأبد.`,
  japanese: `${'彼女は川の名前と、そのそばの道の名前と、橋ができる前にそこを一緒に歩いた人たちの名前を書いた。'.repeat(5)}そして帳面を閉じた。`,
  unbroken: `https://northwind.example/${'ledger-and-river-'.repeat(20)}the-end`,
  // One row, also on a narrow phone with text at 200%.
  row: 'It rained.',
  // Short ones, each with its own last mark; two with both directions in them.
  asked: '“Who kept the key?” she asked, and nobody in the house could say…',
  arabicAsked: 'هل أغلقت الدفتر؟',
  arabicMixed: 'قالت: “It was not a budget.” ثم أغلقت الدفتر!',
  mixed: 'She wrote الدفتر on the cover, and under it: “ours”.',
}
const LINES = [
  'My grandmother kept a ledger in the drawer under the bread.',
  'It was not a budget.',
  'There were no columns for rent or groceries, and the totals never added up to anything.',
  'She set down each coin she gave, the name by it, in ink.',
  WORDS[params.get('words') ?? ''] ??
    (params.get('long') === '1' || worst
      ? // 300 characters, one sentence: what a seeded article can hold.
        'You cannot write a person next to a tap at a gate, not the woman who kept the key on a string round her neck, not the boy who opened it for the cows every evening at six, not the dog that slept across the threshold all winter and would not move for anyone but her, and not the rain that came each March.'
      : 'You cannot write a person next to a tap at a gate.'),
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
  // As the shell: the practice key kept live out of sight, at app open and
  // whenever the balance is read (rate-limited inside).
  useEffect(() => {
    if (s.auth === 'signed-in') renewPracticeKeyQuietly()
  }, [s.auth])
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
  const [amount, setAmount] = useState<MoneyValue>(
    params.get('amount') === 'most' ? AMOUNTS[0]! : ONE
  )
  const [peek, setPeek] = useState<Peek>(null)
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
    // Not ready to send yet (no session): the store's own wait ends it,
    // as `refused`, and the bar says "not sent" then.
    if (!signedIn) return
    // Taken from the store, or no longer there: then nothing is sent.
    if (!firstTip.handed(first.id)) return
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
    // Signed in, practice money covers the press, and this phone has no
    // live key for it (a new phone, or one that ended before the quiet
    // renewal): its key with no prompt; this press sends. The article
    // dock's own rule.
    // False from the step (a first tip under way here): nothing more for
    // this press, never a direct send.
    const built = intentFor()
    if (
      built &&
      sendsFromPracticeHere({
        signedIn,
        started: s.giftStarted,
        keyHere: s.giftKey === 'ready',
        practiceCents: s.balanceCents,
        cents: value.cents,
      })
    ) {
      tipFromPracticeHere(built)
      return
    }
    // Signed in, and this account's practice money never started: the
    // same start as a newcomer's, with no passkey.
    if (
      built &&
      signedIn &&
      !s.giftStarted &&
      openFirstTip(built, { signedIn: true })
    )
      return
    if (!signedIn) {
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
      openSignIn(intent)
      return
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
      : first.phase === 'handed' && first.detail && phase.phase === 'sending'
        ? // As the tip bar does: the wait keeps its words until Sent.
          {
            phase: 'other',
            words: 'Sending',
            amount: phase.amount,
            busy: true,
            detail: first.detail,
          }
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
      <Dock className="qt-newcomer-fixture__dock">
        <span className="qt-newcomer-fixture__caption" data-fixture="caption">
          {COUNT_LABEL}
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
          recipient={WRITER}
          target={chosen === null ? 'article' : 'passage'}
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

// Literata before the first draw, so each case counts its rows in the face an
// article has. A page that cannot load it stays empty.
await Promise.all(
  ["'Literata Fixture'", "'Literata Fixture Ext'"].map((face) =>
    document.fonts.load(`20px ${face}`, 'Aś')
  )
)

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
      {/* As an article has it (shell/PushedScreen.tsx): no bar of places over
          the tip bar. With it, a press on the tip button of a long line meets
          that bar until the page has scrolled to its end. Other cases here
          read the bar. */}
      {params.has('words') ? <span data-shell-chrome="pushed" hidden /> : null}
      <Article />
    </AppShell>
  </BalanceSourceContext.Provider>
)
