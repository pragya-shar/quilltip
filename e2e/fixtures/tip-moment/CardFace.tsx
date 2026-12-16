import { Avatar } from '../../../system/components/Avatar'
import { PassageMark } from '../../../system/components/PassageMark'
import { Prose } from '../../../system/components/Prose'
import { STORY } from './content'

/** The line as an object: the card that was shared is the card that is sent
 * and the card that comes back as the receipt. */
export function CardFace({ sent }: { sent: boolean }) {
  return (
    <div className="tm-card__face">
      <Prose variant="line">
        <p>
          {sent ? (
            <PassageMark state="mine" fresh>
              {STORY.line}
            </PassageMark>
          ) : (
            STORY.line
          )}
        </p>
      </Prose>
      <p className="tm-card__by">
        <Avatar name={STORY.writer} size={30} decorative />
        <span>
          <strong>{STORY.writer}</strong>
          <span>{STORY.title}</span>
        </span>
      </p>
    </div>
  )
}
