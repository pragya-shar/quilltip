import type { Ref } from 'react'
import { Avatar } from '../../../system/components/Avatar'
import { Heading } from '../../../system/components/Heading'
import { PassageMark } from '../../../system/components/PassageMark'
import { Prose } from '../../../system/components/Prose'
import { STORY } from './content'

/** The page a shared link opens: the article, with the line already chosen. */
export function Article({
  sent,
  column,
}: {
  sent: boolean
  column?: Ref<HTMLDivElement>
}) {
  return (
    <article className="tm-article">
      <Heading level={1} variant="display">
        {STORY.title}
      </Heading>
      <p className="tm-byline">
        <Avatar name={STORY.writer} size={42} decorative />
        <span>
          <strong>{STORY.writer}</strong>
          <span>6 min read</span>
        </span>
      </p>
      <div ref={column}>
        <Prose>
          <p>{STORY.before}</p>
          <p>
            <PassageMark
              state={sent ? 'mine' : 'chosen'}
              fresh={sent}
              className="tm-line"
            >
              {STORY.line}
            </PassageMark>{' '}
            {STORY.after}
          </p>
          {[...STORY.rest, ...STORY.rest].map((text, index) => (
            <p key={index}>{text}</p>
          ))}
        </Prose>
      </div>
    </article>
  )
}
