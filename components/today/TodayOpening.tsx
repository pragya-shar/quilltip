import { AppLink } from '@/system/components/AppLink'
import { Avatar } from '@/system/components/Avatar'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { Prose } from '@/system/components/Prose'
import type { TodayOpeningArticle } from './types'

const PUBLISHED = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

/**
 * Before the first paint, on a phone too short for the whole opening:
 * shortens it, one level at a time (`data-today-fit` on <html>), until Read
 * more clears the bar. The space to keep clear is the opening's
 * `scroll-margin-bottom` (today.css). With no script the whole opening
 * shows. Only <html> changes, so the page hydrates as rendered.
 */
const FIT_SCRIPT =
  "try{var r=document.documentElement,o=document.getElementById('today-title').closest('article'),m=parseFloat(getComputedStyle(o).scrollMarginBottom)||0,b=function(){var e=o.querySelectorAll('.qt-today__onward'),y=0;for(var i=0;i<e.length;i++){var x=e[i].getBoundingClientRect();if(x.height)y=x.bottom+scrollY}return y};if(m)for(var k=0;k<3&&b()>innerHeight-m;)r.setAttribute('data-today-fit',String(++k))}catch(e){}"

/** The levels a part of the opening shows at: "0 1" shows at levels 0 and 1. */
const fits = (levels: number[]) => levels.join(' ')

/**
 * The opening's paragraphs, with the words a shorter level hides in runs
 * marked `data-l` (hidden from that level on). `cuts[k]` is the number of
 * the body's words level k + 1 shows.
 */
function Paragraphs({
  paragraphs,
  cuts,
}: {
  paragraphs: string[]
  cuts: number[]
}) {
  const hiddenFrom = (word: number) => {
    const level = cuts.findIndex((words) => word >= words)
    return level < 0 ? 0 : level + 1
  }
  let first = 0
  return paragraphs.map((text, index) => {
    const words = text.split(' ')
    const runs: { level: number; text: string }[] = []
    words.forEach((word, i) => {
      const level = hiddenFrom(first + i)
      const last = runs[runs.length - 1]
      if (last && last.level === level) last.text += ` ${word}`
      else runs.push({ level, text: last ? ` ${word}` : word })
    })
    first += words.length
    const whole = runs.length === 1 ? runs[0]!.level : 0
    return (
      // Each paragraph takes its direction from its text: the lead-in's
      // first line in WebKit follows dir, not unicode-bidi alone.
      <p key={index} dir="auto" data-l={whole || undefined}>
        {whole
          ? text
          : runs.map((run, i) =>
              run.level ? (
                <span key={i} data-l={run.level}>
                  {run.text}
                </span>
              ) : (
                run.text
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
  const levels = [
    {
      readMoreHref: article.readMoreHref,
      minutesLeft: article.minutesLeft,
      peek: article.continues ? article.peek : '',
    },
    ...article.shorter,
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
      data-fits={article.shorter.length || undefined}
    >
      <Heading level={1} variant="display" id="today-title">
        {article.title}
      </Heading>
      <p className="qt-today__byline">
        <Avatar name={article.author.name} size={30} decorative />
        <span className="qt-today__byline-text">
          <AppLink href={writerHref} className="qt-today__writer">
            {article.author.name}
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
          <Paragraphs
            paragraphs={article.paragraphs}
            cuts={article.shorter.map((cut) => cut.words)}
          />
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
      {article.shorter.length ? (
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: FIT_SCRIPT }}
        />
      ) : null}
    </article>
  )
}
