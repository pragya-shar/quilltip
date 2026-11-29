import { AppLink } from '@/system/components/AppLink'
import { Avatar } from '@/system/components/Avatar'
import { Heading } from '@/system/components/Heading'
import type { TodayMoreItem } from './types'

/** Letters of right-to-left scripts: Hebrew, Arabic, Syriac, Thaana, NKo
 * and their presentation forms. */
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/
const LETTER = /\p{L}/u

/** The direction `dir="auto"` gives: that of the first letter. Set on the
 * server so the stylesheet can select right-to-left text by attribute. */
function directionOf(text: string): 'rtl' | 'auto' {
  for (const ch of text)
    if (LETTER.test(ch)) return RTL.test(ch) ? 'rtl' : 'auto'
  return 'auto'
}

/**
 * More to read after the opening: a short list that ends. Each item says
 * what it is (title, first sentence, writer, minutes) and has one plain
 * Read more link that covers the item, so a tap anywhere opens it.
 */
export function MoreToday({ items }: { items: TodayMoreItem[] }) {
  return (
    <section className="qt-today__more" aria-labelledby="today-more">
      <Heading level={2} variant="section" id="today-more">
        More to read
      </Heading>
      <ul className="qt-today__list">
        {items.map((item) => (
          <li key={item.articleId} className="qt-today__item">
            {/* Stored text takes its direction from itself: a clamped box
                in WebKit follows dir, not unicode-bidi alone. */}
            <Heading level={3} variant="title" className="qt-today__item-title">
              <span className="qt-today__clamp" dir={directionOf(item.title)}>
                {item.title}
              </span>
            </Heading>
            <p className="qt-today__item-first" dir={directionOf(item.first)}>
              {item.first}
            </p>
            <p className="qt-today__item-meta">
              <Avatar name={item.author.name} size={24} decorative />
              <span className="qt-today__item-by">
                <bdi>{item.author.name}</bdi>
                <span aria-hidden="true"> · </span>
                <span className="qt-visually-hidden">, </span>
                {item.readMinutes} min
              </span>
              <AppLink
                href={item.href}
                className="qt-today__item-link"
                aria-label={`Read more: ${item.title}`}
              >
                Read more
              </AppLink>
            </p>
          </li>
        ))}
      </ul>
    </section>
  )
}
