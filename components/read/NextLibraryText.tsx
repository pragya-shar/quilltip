import type { LibraryText } from '@/lib/library/texts'
import { AppLink } from '@/system/components/AppLink'
import { MetaDot } from '@/system/components/MetaDot'

/** Read next, under a text of the Quilltip Library: the next one of its list,
 * named as the Library page names it. */
export function NextLibraryText({ text }: { text: LibraryText }) {
  return (
    <li className="qt-read__next-item">
      <p className="qt-read__next-title">{text.title}</p>
      <p className="qt-read__next-by">
        {text.author}
        <MetaDot />
        {text.year}
      </p>
      <AppLink
        className="qt-read__next-link"
        href={`/${text.handle}/${text.slug}`}
        prefetch={false}
        aria-label={`Read more: ${text.title}`}
      >
        Read more
      </AppLink>
    </li>
  )
}
