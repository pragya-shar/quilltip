import '@/components/read/read.css'
import './writer.css'
import { SAMPLE_ACCOUNT_NOTE } from '@/lib/library/credit'
import { ARTICLE_LINK_REL } from '@/lib/tiptap/sanitizeReadingDoc'
import { AppLink } from '@/system/components/AppLink'
import { Avatar } from '@/system/components/Avatar'
import { Heading } from '@/system/components/Heading'
import { MetaDot } from '@/system/components/MetaDot'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import type { PublicTerms } from '@/lib/payments/views'
import { tipFirstPaint } from '@/components/read/tipFirstPaint'
import {
  ARTICLES_MAX,
  ARTICLES_STEP,
  dockArticle,
  type WriterArticle,
  type WriterLine,
  type WriterPage,
} from './writerModel'
import { LineRows } from './LineRows'
import { WriterAction } from './WriterAction'
import { WriterShare } from './WriterShare'
import { OwnLines } from './OwnLines'
import { OwnNothingPublished } from './OwnNothingPublished'
import { NoDock } from './NoDock'
import { WriterDock } from './WriterDock'
import { OthersOnly } from './OthersOnly'

const TITLE_ID = 'writer-name'

type WriterViewProps = {
  writer: WriterPage
  articles: WriterArticle[]
  /** More published articles past the ones shown. */
  more: boolean
  shown: number
  /** Public lines (2 or more people), newest counts first, at most 5. */
  lines: WriterLine[]
  /** The newest article whose tips are on: the dock tips it. */
  tipArticle: WriterArticle | null
  /** Every candidate article is known to have its tips off. */
  nothingToTip: boolean
  tipTerms?: PublicTerms
}

/**
 * A writer's page, as a pushed screen: who they are, the lines readers
 * tipped and their articles, all in the server HTML with plain links. The
 * writer's own view (Edit profile, every tipped line, no dock), Follow and
 * the dock are islands; with no script the page reads as a reader sees it.
 */
export function WriterView({
  writer,
  articles,
  more,
  shown,
  lines,
  tipArticle,
  nothingToTip,
  tipTerms,
}: WriterViewProps) {
  const publicLines =
    lines.length > 0 ? (
      <section className="qt-writer__section" aria-labelledby="writer-lines">
        <Heading level={2} variant="section" id="writer-lines">
          Lines readers tipped
        </Heading>
        <LineRows lines={lines} />
      </section>
    ) : null
  return (
    <PushedScreen>
      <div className="qt-page qt-writer" data-width="read">
        <PushedHeader
          fallbackHref="/"
          backLabel="Back to Today"
          title={writer.name}
          actions={<WriterShare href={writer.href} name={writer.name} />}
        />
        <header className="qt-writer__head" aria-labelledby={TITLE_ID}>
          <Avatar
            name={writer.name}
            src={writer.avatarShown}
            size={56}
            decorative
          />
          <Heading level={1} variant="display" id={TITLE_ID}>
            <bdi>{writer.name}</bdi>
          </Heading>
          {writer.sample ? (
            <p className="qt-writer__sample">{SAMPLE_ACCOUNT_NOTE}</p>
          ) : null}
          {writer.bio ? (
            <p className="qt-writer__bio" dir="auto">
              {writer.bio}
            </p>
          ) : null}
          {writer.sample ? null : (
            <div className="qt-writer__action">
              <WriterAction writerId={writer.userId} name={writer.name} />
            </div>
          )}
          {writer.links.length > 0 ? (
            <ul
              className="qt-writer__links"
              aria-label={`Links ${writer.firstName} added`}
            >
              {writer.links.map((link) => (
                <li key={link.href}>
                  <a href={link.href} rel={ARTICLE_LINK_REL} dir="ltr">
                    <span>{link.host}</span>
                    {link.rest}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </header>
        <OwnLines userId={writer.userId}>{publicLines}</OwnLines>
        <section
          className="qt-writer__section"
          aria-labelledby="writer-articles"
        >
          <Heading level={2} variant="section" id="writer-articles">
            Articles
          </Heading>
          {articles.length === 0 ? (
            <OwnNothingPublished userId={writer.userId} />
          ) : (
            <>
              {!nothingToTip ? null : (
                <OthersOnly userId={writer.userId}>
                  <p className="qt-writer__fine">{`${writer.firstName} has no article to tip yet.`}</p>
                </OthersOnly>
              )}
              <ul className="qt-writer__articles">
                {articles.map((article) => (
                  <li key={article.id} className="qt-writer__article">
                    <Heading
                      level={3}
                      variant="title"
                      className="qt-writer__article-title"
                    >
                      <span dir="auto">{article.title}</span>
                    </Heading>
                    {article.first ? (
                      <p className="qt-writer__article-first" dir="auto">
                        {article.first}
                      </p>
                    ) : null}
                    <p className="qt-writer__article-meta">
                      <span>
                        {article.by ? (
                          <>
                            <bdi>{article.by}</bdi>
                            <MetaDot />
                            {article.minutes}
                          </>
                        ) : (
                          <>
                            {article.minutes}
                            <MetaDot />
                            <time dateTime={article.publishedIso}>
                              {article.published}
                            </time>
                          </>
                        )}
                      </span>
                      <AppLink
                        href={article.href}
                        className="qt-writer__article-link"
                        aria-label={`Read more: ${article.title}`}
                      >
                        Read more
                      </AppLink>
                    </p>
                  </li>
                ))}
              </ul>
              {more && shown < ARTICLES_MAX ? (
                <AppLink
                  href={`${writer.href}?shown=${shown + ARTICLES_STEP}`}
                  className="qt-writer__more"
                  scroll={false}
                >
                  Show more articles
                </AppLink>
              ) : null}
            </>
          )}
        </section>
        {tipArticle ? (
          <WriterDock
            userId={writer.userId}
            article={dockArticle(writer, tipArticle)}
            tip={tipFirstPaint(tipArticle.id, tipTerms)}
            firstName={writer.firstName}
            newest={articles[0]?.id === tipArticle.id}
          />
        ) : (
          <NoDock userId={writer.userId} />
        )}
      </div>
    </PushedScreen>
  )
}
