import { AppLink } from '@/system/components/AppLink'
import './read.css'
import { Heading } from '@/system/components/Heading'
import { Notice } from '@/system/components/Notice'
import { TextLink } from '@/system/components/TextLink'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { CoverImage } from './CoverImage'
import { ArticleEnd } from './ArticleEnd'
import { ArticleIsland } from './ArticleIsland'
import { Byline } from './Byline'
import { ColdFine } from './ColdFine'
import { CreditByline } from './CreditByline'
import { FirstPrint } from './FirstPrint'
import { NextLibraryText } from './NextLibraryText'
import { tipFirstPaint } from './tipFirstPaint'
import { nextLibraryText } from '@/lib/library/nextText'
import type { PublicTerms } from '@/lib/payments/views'
import { SHARE_CHANGED_NOTICE, type SharedLanding } from '@/lib/share/landing'
import {
  SHARED_LINE_ID,
  SHARED_LINE_PLACE_SCRIPT,
} from '@/lib/share/sharedLinePlace'
import { READ_PASSAGE_TIPS_ID } from './readIds'
import {
  READ_BODY_ID,
  READ_MARGIN_ID,
  READ_KEYS_ID,
  READ_TITLE_ID,
  islandArticle,
  type ReadArticle,
  type ReadNextItem,
} from './readModel'
import { writtenBy } from './writtenBy'

/** A build with the first-tip path on: a signed-out press can be a tip. */
const FIRST_TIP_ON = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'

type ArticleViewProps = {
  article: ReadArticle
  /** The body as server HTML (`renderReadingHtml`). */
  bodyHtml: string
  readNext: ReadNextItem[]
  /** The money layer's public tip terms, for the tip bar's first paint;
   * undefined when not read in time. */
  tipTerms?: PublicTerms
  /** On a shared line's page (/p/<code>): the line, drawn in the body and
   * adopted by the line engine, or the changed notice above the title
   * (server HTML). */
  shared?: SharedLanding
  /** The body holds the shared line's mark (`markSharedLine`): a script
   * right after it places the line at the reading line before paint. */
  placeShared?: { nonce?: string }
}

/**
 * The article, as a pushed screen. Everything a reader needs is in this
 * component's server HTML: the title, the byline, the full text, the end
 * and Read next, with plain links. The reading progress, the line choice,
 * the place and the tip bar are islands that attach to text already on the
 * page; none of them hides or delays it, so the article reads with no
 * script.
 */
export function ArticleView({
  article,
  bodyHtml,
  readNext,
  tipTerms,
  shared,
  placeShared,
}: ArticleViewProps) {
  // Under a text of the Library, the next one comes first, and once: until
  // its account is marked, the list can hold it as an article too.
  const libraryNext =
    article.credit?.from.kind === 'library'
      ? nextLibraryText(article.writer.username, article.slug)
      : null
  const articlesNext = libraryNext
    ? readNext.filter(
        ({ href }) => href !== `/${libraryNext.handle}/${libraryNext.slug}`
      )
    : readNext
  return (
    <PushedScreen>
      <div className="qt-page qt-read" data-width="read">
        <PushedHeader
          fallbackHref="/"
          backLabel="Back to Today"
          // Who wrote it first: on a narrow header the title is what gets
          // cut, never the writer.
          title={`${writtenBy(article)} · ${article.title}`}
        />
        <article className="qt-read__article" aria-labelledby={READ_TITLE_ID}>
          {shared?.kind === 'changed' ? (
            <Notice className="qt-read__shared-notice">
              {SHARE_CHANGED_NOTICE}
            </Notice>
          ) : null}
          <header className="qt-read__head">
            <Heading level={1} variant="display" id={READ_TITLE_ID}>
              {article.title}
            </Heading>
            {article.credit ? (
              <CreditByline
                credit={article.credit}
                readTime={article.readTime}
              />
            ) : (
              <Byline article={article} />
            )}
          </header>
          {/* With no script nothing places the shared line: a plain link
              to it, under who wrote it. */}
          {placeShared ? (
            <noscript>
              <p className="qt-read__shared-jump">
                <TextLink href={`#${SHARED_LINE_ID}`} variant="standalone">
                  Go to the shared line
                </TextLink>
              </p>
            </noscript>
          ) : null}
          <CoverImage src={article.coverImage} small={article.coverSmall} />
          {/* Said only once the keys work: the line engine shows it and
              points the body at it. Hidden with no script. */}
          <p id={READ_KEYS_ID} className="qt-visually-hidden" hidden>
            Select words, or use the arrow keys and Enter to choose a sentence.
            Tab to the tip button. Escape clears the choice.
          </p>
          <div className="qt-read__body">
            <div
              id={READ_MARGIN_ID}
              className="qt-read__margin"
              aria-hidden="true"
            />
            {/* The system's Prose, as a plain element: the body is HTML. */}
            <div
              id={READ_BODY_ID}
              className="qt-prose qt-read__prose"
              data-variant="read"
              data-lead-in=""
              // One keyboard stop: the arrow keys move between sentences
              // and Enter chooses a line (the island adds this).
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the body is the keyboard surface for choosing a line
              tabIndex={0}
              role="region"
              aria-label="Article text"
              dangerouslySetInnerHTML={{ __html: bodyHtml }}
            />
            {placeShared ? (
              <script
                nonce={placeShared.nonce}
                dangerouslySetInnerHTML={{ __html: SHARED_LINE_PLACE_SCRIPT }}
              />
            ) : null}
          </div>
          <FirstPrint credit={article.credit} />
          <ArticleEnd article={article} />
        </article>
        {shared ? null : <div id={READ_PASSAGE_TIPS_ID} />}
        {libraryNext || articlesNext.length > 0 ? (
          <section className="qt-read__next" aria-labelledby="read-next">
            <Heading level={2} variant="section" id="read-next">
              Read next
            </Heading>
            <ul className="qt-read__next-list">
              {libraryNext ? <NextLibraryText text={libraryNext} /> : null}
              {articlesNext.map((item) => (
                <li key={item.id} className="qt-read__next-item">
                  <p className="qt-read__next-title">{item.title}</p>
                  {item.opening ? (
                    <p className="qt-read__next-opening">{item.opening}</p>
                  ) : null}
                  <AppLink
                    className="qt-read__next-link"
                    href={item.href}
                    aria-label={`Read more: ${item.title}`}
                  >
                    Read more
                  </AppLink>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {/* The tip bar's first paint, from the server: no payments code
            loads with the page. */}
        <ArticleIsland
          article={islandArticle(article)}
          tip={tipFirstPaint(article.id, tipTerms)}
          fine={FIRST_TIP_ON ? <ColdFine /> : undefined}
          // A shared line's page: its line, or null to open at the top.
          landing={
            shared
              ? shared.kind === 'line'
                ? shared.passage
                : null
              : undefined
          }
        />
      </div>
    </PushedScreen>
  )
}
