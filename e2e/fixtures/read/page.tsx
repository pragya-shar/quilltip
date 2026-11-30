import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import '../system/fixture.css'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { AppShell } from '../../../shell/AppShell'
import { SheetHost } from '../../../shell/SheetHost'
import { BalanceSourceContext } from '../../../shell/balance'
import { ArticleView } from '../../../components/read/ArticleView'
import { toReadArticle } from '../../../components/read/readModel'
import { TippedLinesSourceContext } from '../../../hooks/read/tippedLines'
import { PaymentsRuntimeContext } from '../../../lib/payments/runtime'
import { ARTICLE } from './article'
import { fakeRuntime, useFakeBalanceReading } from './payments'
import { useFixtureTippedLines } from './tippedLines'
import { firstTipWriter } from '../../../shell/firstTip'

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

// `?firstTipEnd=elsewhere` (a build with the first-tip path on): a first
// tip for another article ended unsent while no article bar was shown, with
// the longest names the sentence takes. This article's bar says it.
if (query.get('firstTipEnd') === 'elsewhere') {
  firstTipWriter.set({
    phase: 'refused',
    id: 'first-tip-ended',
    articleId: 'another-article',
    notSent: true,
    about: {
      amount: '$10.25',
      writer: 'Aleksandra Wiśniewska-Kowalczyk',
      // 32 characters: the longest title the sentence names.
      title: 'Notes from the Northwind harbour',
    },
  })
  document.documentElement.setAttribute('data-first-tip-end', '')
}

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
          />
        </AppShell>
      </TippedLinesSourceContext.Provider>
    </PaymentsRuntimeContext.Provider>
  </BalanceSourceContext.Provider>
)
