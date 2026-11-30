import { AppLink } from '@/system/components/AppLink'
import { Avatar } from '@/system/components/Avatar'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { Prose } from '@/system/components/Prose'
import { OpeningFit } from './OpeningFit'
import { FIT_SCRIPT } from './fitOpening'
import type { TodayOpeningArticle } from './types'

const PUBLISHED = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

/** The levels a part of the opening shows at: "0 1" shows at levels 0 and 1. */
const fits = (levels: number[]) => levels.join(' ')

/**
 * The opening's paragraphs, with the words a shorter level hides in runs
 * marked `data-l` (hidden from that level on). `cuts[k]` is what level
 * k + 1 shows: the body's first `words` words and, when that ends inside a
 * sentence, an "…" shown only at the levels that end there (`data-fit`).
 */
function Paragraphs({
  paragraphs,
  cuts,
}: {
  paragraphs: string[]
  cuts: { words: number; ellipsis?: boolean }[]
}) {
  const hiddenFrom = (word: number) => {
    const level = cuts.findIndex(({ words }) => word >= words)
    return level < 0 ? 0 : level + 1
  }
  /** The levels whose cut ends with an ellipsis after `words` words. */
  const endingAt = (words: number) =>
    cuts.flatMap((cut, k) =>
      cut.ellipsis === true && cut.words === words ? [k + 1] : []
    )
  let first = 0
  return paragraphs.map((text, index) => {
    const words = text.split(' ')
    type Part = { level: number; text: string } | { ellipsis: number[] }
    const parts: Part[] = []
    words.forEach((word, i) => {
      const level = hiddenFrom(first + i)
      const last = parts[parts.length - 1]
      if (last && 'text' in last && last.level === level)
        last.text += ` ${word}`
      else parts.push({ level, text: parts.length ? ` ${word}` : word })
      const ends = endingAt(first + i + 1)
      if (ends.length && i < words.length - 1) parts.push({ ellipsis: ends })
    })
    first += words.length
    const only = parts.length === 1 ? parts[0]! : null
    const whole = only && 'text' in only ? only.level : 0
    return (
      // Each paragraph takes its direction from its text: the lead-in's
      // first line in WebKit follows dir, not unicode-bidi alone.
      <p key={index} dir="auto" data-l={whole || undefined}>
        {whole
          ? text
          : parts.map((part, i) =>
              'ellipsis' in part ? (
                <span key={i} data-fit={fits(part.ellipsis)} aria-hidden="true">
                  …
                </span>
              ) : part.level ? (
                <span key={i} data-l={part.level}>
                  {part.text}
                </span>
              ) : (
                part.text
              )
            )}
      </p>
    )
  })
}

/** Equal parts of the levels shown once, marked with every level they serve. */
function grouped<T>(items: T[], key: (item: T) => string) {
  const groups = new Map<string, { item: T; levels: number[] }>()
  items.forEach((item, level) => {
    const k = key(item)
    const group = groups.get(k)
    if (group) group.levels.push(level)
    else groups.set(k, { item, levels: [level] })
  })
  return [...groups.values()]
}

/**
 * The opening: an article already underway. Title, byline, its first
 * paragraphs in the reading face (the first line in small capitals), then,
 * when the article goes on, its next words in one line fading into Read
 * more, so the fade never covers text the reader was shown. Read more as
 * a plain link and the time left. Server HTML; nothing here needs a script,
 * and nothing moves or covers it. On a short phone a script before the
 * first paint shows a shorter opening with its own Read more, so Read more
 * is on the first screen and never skips a word that was hidden.
 */
export function TodayOpening({
  article,
  nonce,
}: {
  article: TodayOpeningArticle
  /** The CSP nonce for the inline script that fits the opening. */
  nonce?: string
}) {
  const writerHref = `/${encodeURIComponent(article.author.username)}`
  // Only well-formed levels whose link stays on this article (its top, or
  // a place in it): an earlier or malformed backend answer renders the full
  // opening alone.
  const own =
    article.href.startsWith('/') && !article.href.startsWith('//')
      ? article.href
      : null
  const shorter = (
    Array.isArray(article.shorter) ? article.shorter : []
  ).filter(
    (level) =>
      !!own &&
      Number.isInteger(level?.words) &&
      level.words > 0 &&
      typeof level.peek === 'string' &&
      typeof level.minutesLeft === 'number' &&
      typeof level.readMoreHref === 'string' &&
      (level.readMoreHref === own || level.readMoreHref.startsWith(`${own}#`))
  )
  const levels = [
    {
      readMoreHref: article.readMoreHref,
      minutesLeft: article.minutesLeft,
      peek: article.continues ? article.peek : '',
    },
    ...shorter,
  ]
  const peeks = grouped(levels, (level) => level.peek).filter(
    (group) => group.item.peek
  )
  const onwards = grouped(
    levels,
    (level) => `${level.readMoreHref} ${level.minutesLeft}`
  )
  return (
    <article
      className="qt-today__opening"
      aria-labelledby="today-title"
      data-fits={shorter.length || undefined}
    >
      <Heading level={1} variant="display" id="today-title">
        {article.title}
      </Heading>
      <p className="qt-today__byline">
        <Avatar name={article.author.name} size={30} decorative />
        <span className="qt-today__byline-text">
          <AppLink href={writerHref} className="qt-today__writer">
            <bdi>{article.author.name}</bdi>
          </AppLink>
          <span className="qt-today__meta">
            {article.readMinutes} min
            <span aria-hidden="true"> · </span>
            <span className="qt-visually-hidden">, published </span>
            <time dateTime={new Date(article.publishedAt).toISOString()}>
              {PUBLISHED.format(article.publishedAt)}
            </time>
          </span>
        </span>
      </p>
      <div
        className="qt-today__text"
        data-continues={peeks.length ? '' : undefined}
      >
        <Prose className="qt-today__prose" leadIn>
          <Paragraphs paragraphs={article.paragraphs} cuts={shorter} />
        </Prose>
        {/* What comes next, faded: a sign the article goes on. Read more
            continues where it starts, so it is not read here. */}
        {peeks.map(({ item, levels }) => (
          <p
            key={levels[0]}
            className="qt-today__peek"
            aria-hidden="true"
            data-fit={fits(levels)}
          >
            {item.peek}
          </p>
        ))}
      </div>
      {onwards.map(({ item, levels }) => (
        <p key={levels[0]} className="qt-today__onward" data-fit={fits(levels)}>
          {/* Continues at the start of the paragraph the opening ended in. */}
          <Button href={item.readMoreHref} variant="primary" size="l">
            {/* Named like the list's links, "Read more: {title}", in one
                hidden span: a hidden span beside visible text adds a space. */}
            <span aria-hidden="true">Read more</span>
            <span className="qt-visually-hidden">{`Read more: ${article.title}`}</span>
          </Button>
          {item.minutesLeft > 0 ? (
            <span className="qt-today__left">{item.minutesLeft} min left</span>
          ) : null}
        </p>
      ))}
      {/* Fits the opening before the first paint of a full load; on an
          arrival from inside the app, OpeningFit does. */}
      {shorter.length ? (
        <>
          <script
            nonce={nonce}
            dangerouslySetInnerHTML={{ __html: FIT_SCRIPT }}
          />
          <OpeningFit />
        </>
      ) : null}
    </article>
  )
}
