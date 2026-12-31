import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import '../system/fixture.css'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { AppShell } from '../../../shell/AppShell'
import { SheetHost } from '../../../shell/SheetHost'
import { BalanceSourceContext } from '../../../shell/balance'
import { ArticleView } from '../../../components/read/ArticleView'
import { WriterView } from '../../../components/writer/WriterView'
import type { WriterArticle } from '../../../components/writer/writerModel'
import { shownLink, writerLinks } from '../../../lib/profile/writerLinks'
import type { SharedLanding } from '../../../lib/share/landing'
import { drawSharedLine } from '../../../lib/share/drawSharedLine'
import { SHARED_LINE_PLACE_SCRIPT } from '../../../lib/share/sharedLinePlace'
import { nextLibraryText } from '../../../lib/library/nextText'
import { LIBRARY_TEXTS, sourceNameOf } from '../../../lib/library/texts'
import { toReadArticle } from '../../../components/read/readModel'
import { TippedLinesSourceContext } from '../../../hooks/read/tippedLines'
import { VisiblePair } from '../../../lib/auth/privateView'
import { earlierEnds } from '../../../lib/payments/earlierEnds'
import { PaymentsRuntimeContext } from '../../../lib/payments/runtime'
import { paymentsStore } from '../../../lib/payments/store'
import { ARTICLE, LINES } from './article'
import { useFixturePair, useFixtureSession } from './convex-react'
import { fakeRuntime, useFakeBalanceReading } from './payments'
import { useFixtureTippedLines } from './tippedLines'
import { RouteBoundary, UnguardedRead } from './routeBoundary'
import { firstTipWriter } from '../../../shell/firstTip'
import './practiceKey'
import './cold'
import './firstTipServices'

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

// The app's router writes a state on the entry of every page it draws.
history.replaceState(history.state ?? { __NA: true }, '')

const query = new URLSearchParams(location.search)
// `?writer=`: the writer's name in other lengths. `longest` has the longest
// first name a tip's words show (20 letters), `over` one past it (24
// letters, shown as "the writer"), `one` a one-letter name, `fifty` a name of
// 50 letters whose first name is the longest shown, `arabic` a name written
// right to left.
const WRITER_NAMES: Record<string, string> = {
  long: 'Bartholomew Reyes',
  longest: 'Wolfgangalexandrovic Reyes',
  over: 'Wolfgangalexandrovichius Reyes',
  one: 'Q',
  fifty: 'Wolfgangalexandrovic Featherstonehaugh-Montgomerys',
  arabic: 'عبدالرحمن الحسيني',
}
const writerName = WRITER_NAMES[query.get('writer') ?? '']
// `?title=`: the article's title, as the writer wrote it.
const title = query.get('title')
// `?credit=`: a text Quilltip put up itself. `library`, in the public domain
// and shortened; `long`, with a long author and source; `earlier`, one that
// was in print before its book; `sample`, written to test the site.
const EARLIER = LIBRARY_TEXTS.find(({ slug }) => slug === 'the-way-to-wealth')!
const CREDITS = {
  library: {
    kind: 'library',
    author: 'Joseph Conrad',
    work: 'The Mirror of the Sea',
    book: 'The Mirror of the Sea',
    year: 1906,
    sourceName: 'Project Gutenberg',
    sourceUrl: 'https://www.gutenberg.org/ebooks/1058',
    shortened: true,
  },
  long: {
    kind: 'library',
    author: 'Robert Bontine Cunninghame Graham of Gartmore',
    work: 'Success',
    book: 'Success',
    year: 1902,
    sourceName: 'Project Gutenberg',
    sourceUrl: 'https://www.gutenberg.org/ebooks/1058',
    shortened: true,
  },
  earlier: {
    kind: 'library',
    author: EARLIER.author,
    work: EARLIER.work,
    book: EARLIER.book,
    year: EARLIER.year,
    sourceName: 'Wikisource',
    sourceUrl: EARLIER.sourceUrl,
    shortened: true,
  },
  sample: { kind: 'sample' },
} as const
const credit = CREDITS[query.get('credit') as keyof typeof CREDITS]
// `?text=`: a text of the Library, by its slug, at its own address.
const text = LIBRARY_TEXTS.find(({ slug }) => slug === query.get('text'))
const libraryText = text && {
  slug: text.slug,
  title: text.title,
  author: { ...ARTICLE.author, username: text.handle },
  credit: {
    kind: 'library' as const,
    author: text.author,
    work: text.work,
    book: text.book,
    year: text.year,
    sourceName: sourceNameOf(text.sourceUrl),
    sourceUrl: text.sourceUrl,
    shortened: text.shortened,
  },
}
const articleFixture = {
  ...ARTICLE,
  ...libraryText,
  ...(credit ? { credit } : {}),
  ...(title ? { title } : {}),
  ...(writerName ? { author: { ...ARTICLE.author, name: writerName } } : {}),
}

// `?cover=yes`: the article has a cover, and a smaller copy of it for phones
// (`/images/cover/`, server.mjs). Set on the model: the site's cover rule
// takes a stored file only, and the fixture has no storage.
const coverFixture =
  query.get('cover') === 'yes'
    ? {
        coverImage: `/images/cover/${query.get('run')}/full.png`,
        coverSmall: `/images/cover/${query.get('run')}/small.png`,
      }
    : {}

// The shell's pre-paint marker, as its script sets it for a browser that
// holds a session token: every scenario but a signed-out visitor.
if (query.get('pay') !== 'signed-out')
  document.documentElement.setAttribute('data-session', 'held')

// A first tip that ended unsent (a build with the first-tip path on), as
// this article's bar says it: `elsewhere`, for another article, ended while
// no article bar was shown, with the longest title the sentence names;
// `here`, for this one; `unsaved`, for this one, a save that did not come.
// `?firstTipEnd=` on load, `endFirstTip` later, with the other article's
// writer.
const endFirstTip = (
  where: 'elsewhere' | 'here' | 'unsaved',
  writer = 'Aleksandra Wiśniewska-Kowalczyk'
) => {
  firstTipWriter.set({
    phase: 'refused',
    id: 'first-tip-ended',
    articleId: where === 'elsewhere' ? 'another-article' : ARTICLE._id,
    notSent: true,
    ...(where === 'unsaved' ? { unconfirmed: true, unsaved: true } : {}),
    about: {
      amount: '$10.25',
      writer,
      // 32 characters: the longest title the sentence names.
      title: 'Notes from the Northwind harbour',
    },
  })
  document.documentElement.setAttribute('data-first-tip-end', '')
}
Object.assign(window, { endFirstTip })
const firstTipEnd = query.get('firstTipEnd')
if (
  firstTipEnd === 'elsewhere' ||
  firstTipEnd === 'here' ||
  firstTipEnd === 'unsaved'
)
  endFirstTip(firstTipEnd, query.get('endWriter') ?? undefined)

// A tip of an earlier page load is over, and nobody can tell whether it was
// sent: the money layer says so (lib/payments/earlierEnds.ts).
const loseEarlierTip = () => {
  const pair = paymentsStore.get().session
  if (!pair) throw new Error('[fixture] nobody is signed in')
  const entry = {
    ...{ requestId: 'fixture-lost', userId: pair.split('|')[0]! },
    ...{ articleId: ARTICLE._id, passage: null, amountCents: 100 },
    ...{ estimate: '0', createdAt: Date.now() - 86_400_000 },
    meta: { articleTitle: '', writerName: '', href: null },
  }
  earlierEnds.add(
    { pair, ids: [entry.requestId], entry, outcome: 'lost' },
    false
  )
}
Object.assign(window, { loseEarlierTip })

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
// `nbsp`: the same, with a no-break space in the page's text and a plain
// space in the shared text (as `shares.resolve` normalises it); `stale`:
// the same offsets with text the body no longer reads; `changed`: the line
// changed since it was shared; `long`: a sentence that fills a small phone's
// screen at large text, and `pesos` one that has just the room there. Offsets are found in the rendered body's
// text, as the kept line's are (convex-react.ts). The line is drawn in the
// body and placed before the first paint, as the server page does.
const sharedKind = query.get('shared')
if (sharedKind === 'nbsp')
  window.__READ_BODY__ = window.__READ_BODY__.replace(
    'rarely remembers',
    'rarely\u00a0remembers'
  )
function sharedLanding(): SharedLanding | undefined {
  const kind = sharedKind
  if (kind === 'changed') return { kind: 'changed', code: 'k7m2p9qa' }
  if (!['line', 'stale', 'nbsp', 'long', 'pesos'].includes(kind ?? ''))
    return undefined
  const body = document.createElement('div')
  body.innerHTML = window.__READ_BODY__
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const text =
    kind === 'long' || kind === 'pesos'
      ? LINES[kind]
      : kind === 'nbsp'
        ? 'It rarely\u00a0remembers anyone.'
        : 'It rarely remembers anyone.'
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
          text:
            kind === 'stale'
              ? 'It seldom remembers anyone.'
              : text.replace('\u00a0', ' '),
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

const shared = sharedLanding()
const marked =
  shared?.kind === 'line'
    ? // The server's drawing, in an inert document of the browser's.
      drawSharedLine(
        document.implementation.createHTMLDocument(''),
        window.__READ_BODY__,
        shared.passage
      )
    : null

const articleView = (
  <ArticleView
    article={{
      ...toReadArticle(articleFixture, Date.UTC(2026, 10, 28)),
      ...coverFixture,
      // As the server render reads it: `?tippable=no` is an article
      // not registered for tips.
      tippable: query.get('tippable') === 'no' ? false : true,
    }}
    bodyHtml={marked ?? window.__READ_BODY__}
    readNext={readNext}
    libraryNext={
      text ? nextLibraryText(text.handle, text.slug, LIBRARY_TEXTS) : null
    }
    tipTerms={tipTerms}
    shared={shared}
    placeShared={marked ? {} : undefined}
  />
)

// `?links=<address>`, once for each: the links the writer added.
const writerLinksShown = writerLinks(query.getAll('links')).map((href) => ({
  href,
  ...shownLink(href),
}))

// `?page=writer`: the writer's page, as a reader sees it, its dock tipping
// this article (the newest one), and two older articles under it.
function writerView() {
  const read = toReadArticle(articleFixture, Date.UTC(2026, 10, 28))
  const newest: WriterArticle = {
    id: read.id,
    slug: read.slug,
    title: read.title,
    href: read.href,
    first: LINES.opening,
    minutes: '6 min',
    published: 'Nov 26',
    publishedIso: '2026-11-26',
    version: { updatedAt: ARTICLE.updatedAt, contentVersion: 1 },
  }
  const older = (
    [
      ['The bus ticket I kept for twenty years', 'It was blue once.'],
      ['What the market owed my mother', 'She kept the list in her apron.'],
    ] as const
  ).map(
    ([title, first], at): WriterArticle => ({
      ...newest,
      id: `${read.id.slice(0, -1)}${at + 2}` as WriterArticle['id'],
      slug: `older-${at + 1}`,
      title,
      href: `${read.writer.href}/older-${at + 1}`,
      first,
      published: 'Oct 2',
      publishedIso: '2026-10-02',
    })
  )
  return (
    <WriterView
      writer={{
        userId: read.writer.id!,
        username: read.writer.username,
        name: read.writer.name,
        firstName: read.writer.firstName,
        bio: 'Writes about money, families and the things people keep.',
        avatar: null,
        avatarShown: null,
        links: writerLinksShown,
        href: read.writer.href,
        payTo: read.writer.payTo,
        // `?sample=yes`: an account Quilltip made to test the site.
        ...(query.get('sample') === 'yes' && { sample: true as const }),
      }}
      articles={[newest, ...older]}
      more={false}
      shown={3}
      lines={[]}
      tipArticle={newest}
      nothingToTip={false}
      tipTerms={tipTerms}
    />
  )
}

/** The writer page: whose session this browser holds, known before the
 * sign-in is confirmed, as the app's provider gives it. */
const Session = ({ children }: { children: ReactNode }) => (
  <VisiblePair.Provider value={useFixtureSession()}>
    {children}
  </VisiblePair.Provider>
)

function FixtureVisiblePair({ children }: { children: React.ReactNode }) {
  const pair = useFixturePair()
  return <VisiblePair.Provider value={pair}>{children}</VisiblePair.Provider>
}

const root = createRoot(document.getElementById('root')!)
const page = (
  <FixtureVisiblePair>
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
            {/* `?route=unguarded`: inside the stand-in for Next's boundary,
                with a live read that has none of its own (routeBoundary). */}
            {query.get('page') === 'writer' ? (
              <Session>{writerView()}</Session>
            ) : query.get('route') === 'unguarded' ? (
              <RouteBoundary>
                <UnguardedRead />
                {articleView}
              </RouteBoundary>
            ) : (
              articleView
            )}
          </AppShell>
        </TippedLinesSourceContext.Provider>
      </PaymentsRuntimeContext.Provider>
    </BalanceSourceContext.Provider>
  </FixtureVisiblePair>
)
// A script React renders does not run here. With the shared line drawn, the
// page renders in this task and the place script runs right after it,
// before the first paint; every other page renders as it always has.
if (marked) {
  flushSync(() => root.render(page))
  new Function(SHARED_LINE_PLACE_SCRIPT)()
} else root.render(page)
