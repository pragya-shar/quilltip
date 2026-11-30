import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import '../system/fixture.css'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { AppShell } from '../../../shell/AppShell'
import { SheetHost } from '../../../shell/SheetHost'
import { BalanceSourceContext } from '../../../shell/balance'
import { ArticleView } from '../../../components/read/ArticleView'
import type { SharedLanding } from '../../../lib/share/landing'
import { toReadArticle } from '../../../components/read/readModel'
import { TippedLinesSourceContext } from '../../../hooks/read/tippedLines'
import { PaymentsRuntimeContext } from '../../../lib/payments/runtime'
import { ARTICLE } from './article'
import { fakeRuntime, useFakeBalanceReading } from './payments'
import { useFixtureTippedLines } from './tippedLines'

// The article view inside the real application shell, with no backend: the
// body HTML is rendered by the fixture server with the server renderer and
// handed over in the page; money comes from the fake runtime. What
// e2e/read.spec.ts drives. `?pay=` picks the payments scenario,
// `?signin=sheet` registers a stand-in sign-in sheet, `?tippable=no` is an
// article not registered for tips.
declare global {
  interface Window {
    __READ_BODY__: string
  }
}

const query = new URLSearchParams(location.search)

// The shell's pre-paint marker, as its script sets it for a browser that
// holds a session token: every scenario but a signed-out visitor.
if (query.get('pay') !== 'signed-out')
  document.documentElement.setAttribute('data-session', 'held')

/**
 * The money layer's public tip terms as the server read them, for the tip
 * bar's first paint: a $1 default (the signed-out offer's at `offer=low`,
 * 10¢), or `?terms=low` (10¢), `none` (no price), `late` (not read in time).
 */
const TERMS = {
  perTipCents: 1000,
  minTipCents: 10,
  quickTipMaxCents: 500,
  defaultTipCents: 100,
  priceUsd: 0.1,
  // A price read just now, within the money layer's age limit (30 min).
  priceAt: Date.now(),
  priceMaxAgeMs: 30 * 60 * 1000,
}
const LOW_TERMS = { ...TERMS, perTipCents: 64 }
const termsSetting =
  query.get('terms') ??
  (query.get('pay') === 'signed-out' && query.get('offer') !== 'high'
    ? 'low'
    : 'dollar')
const tipTerms =
  termsSetting === 'late'
    ? undefined
    : termsSetting === 'none'
      ? null
      : termsSetting === 'low'
        ? LOW_TERMS
        : TERMS

// `?signin=sheet`: the sign-in sheet is the system fixture's stand-in,
// declared in place of shell/sheets/signin.ts (server.mjs).

// `?shared=line`: a shared line's page for the quote's last sentence;
// `stale`: the same offsets with text the body no longer reads; `changed`:
// the line changed since it was shared. Offsets are found in the rendered
// body's text, as the kept line's are (convex-react.ts).
function sharedLanding(): SharedLanding | undefined {
  const kind = query.get('shared')
  if (kind === 'changed') return { kind: 'changed', code: 'k7m2p9qa' }
  if (kind !== 'line' && kind !== 'stale') return undefined
  const body = document.createElement('div')
  body.innerHTML = window.__READ_BODY__
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const text = 'It rarely remembers anyone.'
  let seen = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('figcaption, [data-read-skip]')) continue
    const at = node.textContent!.indexOf(text)
    if (at >= 0)
      return {
        kind: 'line',
        code: 'k7m2p9qa',
        passage: {
          startOffset: seen + at,
          endOffset: seen + at + text.length,
          text: kind === 'stale' ? 'It seldom remembers anyone.' : text,
        },
      }
    seen += node.textContent!.length
  }
  return undefined
}

const readNext = [
  {
    id: 'next-1',
    title: 'The last keeper of the Ras al-Hadd light',
    href: '/noor/the-last-keeper',
    opening:
      'Salim climbs the stairs every evening, though the lamp is automatic now.',
  },
]

createRoot(document.getElementById('root')!).render(
  <BalanceSourceContext.Provider value={useFakeBalanceReading}>
    <PaymentsRuntimeContext.Provider value={fakeRuntime}>
      <TippedLinesSourceContext.Provider value={useFixtureTippedLines}>
        <AppShell
          beside={
            <>
              <SheetHost />
              <ToastRegion />
            </>
          }
        >
          <ArticleView
            article={{
              ...toReadArticle(ARTICLE, Date.UTC(2026, 10, 28)),
              // As the server render reads it: `?tippable=no` is an article
              // not registered for tips.
              tippable: query.get('tippable') === 'no' ? false : true,
            }}
            bodyHtml={window.__READ_BODY__}
            readNext={readNext}
            tipTerms={tipTerms}
            shared={sharedLanding()}
          />
        </AppShell>
      </TippedLinesSourceContext.Provider>
    </PaymentsRuntimeContext.Provider>
  </BalanceSourceContext.Provider>
)
