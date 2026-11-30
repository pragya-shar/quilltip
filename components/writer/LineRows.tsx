import { AppLink } from '@/system/components/AppLink'
import type { WriterLine } from './lines'

/** Tipped lines: the line, then its figure and its article. Each row opens
 * the article. */
export function LineRows({ lines }: { lines: WriterLine[] }) {
  return (
    <ul className="qt-writer__lines">
      {lines.map((line) => (
        <li key={line.passageId} className="qt-writer__line">
          <AppLink href={line.href} className="qt-writer__line-link">
            <span className="qt-writer__line-text" dir="auto">
              {line.text}
            </span>
            <span className="qt-writer__fine">
              {line.figure}
              <span aria-hidden="true"> · </span>
              <span className="qt-visually-hidden">, </span>
              <bdi>{line.articleTitle}</bdi>
            </span>
          </AppLink>
        </li>
      ))}
    </ul>
  )
}
