import { AppLink } from '@/system/components/AppLink'
import './read.css'
import { Avatar } from '@/system/components/Avatar'
import { Heading } from '@/system/components/Heading'
import { Notice } from '@/system/components/Notice'
import { TextLink } from '@/system/components/TextLink'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { CoverImage } from './CoverImage'
import { ArticleIsland } from './ArticleIsland'
import { ColdFine } from './ColdFine'
import { tipFirstPaint } from './tipFirstPaint'
import type { PublicTerms } from '@/lib/payments/views'
import { SHARE_CHANGED_NOTICE, type SharedLanding } from '@/lib/share/landing'
import {
  SHARED_LINE_ID,
  SHARED_LINE_PLACE_SCRIPT,
} from '@/lib/share/sharedLinePlace'
import { ReadingProgress } from './ReadingProgress'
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
  return (
    <PushedScreen>
      <ReadingProgress />
      <div className="qt-page qt-read" data-width="read">
        <PushedHeader
          fallbackHref="/"
          backLabel="Back to Today"
          // Who wrote it first: on a narrow header the title is what gets
          // cut, never the writer.
          title={`${article.writer.name} · ${article.title}`}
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
            <p className="qt-read__byline">
              <Avatar
                name={article.writer.name}
                src={article.writer.avatar}
                size={42}
                decorative
              />
              <span className="qt-read__byline-text">
                {/* A plain link while the writer page is a legacy page; an
                    in-app link once it is the app's (AppLink decides). */}
                <AppLink
                  className="qt-read__writer"
                  href={article.writer.href}
                  prefetch={false}
                >
                  {article.writer.name}
                </AppLink>
                {article.readTime || article.published ? (
                  <span className="qt-read__meta">
                    {article.readTime}
                    {article.readTime && article.published ? (
                      <span aria-hidden="true"> · </span>
                    ) : null}
                    {article.published ? (
                      <time dateTime={article.publishedIso ?? undefined}>
                        {article.published}
                      </time>
                    ) : null}
                  </span>
                ) : null}
              </span>
            </p>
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
          <CoverImage src={article.coverImage} />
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
          <footer className="qt-read__end">
            <Avatar
              name={article.writer.name}
              src={article.writer.avatar}
              size={56}
              decorative
            />
            <p className="qt-read__end-name">{article.writer.name}</p>
            <TextLink href={article.writer.href} variant="standalone">
              {`Read more from ${article.writer.firstName}`}
            </TextLink>
          </footer>
        </article>
        {shared ? null : <div id={READ_PASSAGE_TIPS_ID} />}
        {readNext.length > 0 ? (
          <section className="qt-read__next" aria-labelledby="read-next">
            <Heading level={2} variant="section" id="read-next">
              Read next
            </Heading>
            <ul className="qt-read__next-list">
              {readNext.map((item) => (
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
