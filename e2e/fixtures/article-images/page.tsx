// What runs once scripts load, for the article image fixture (#615): the
// profile photos, Write's Read it (the draft as a reader gets it) and Write's
// editor surface, each on the fixture article.
import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../components/read/read.css'
import '../../../components/write/write.css'
import { UserAvatar } from '../../../components/ui/user-avatar'
import { ReadIt } from '../../../components/write/editor/ReadIt'
import { WritingSurface } from '../../../components/write/editor/WritingSurface'
import { AVATARS, article } from './article'

const nothing = () => {}

function Fixture() {
  return (
    <>
      <section data-reader="avatars">
        <h2>Profile photos</h2>
        <div style={{ display: 'flex', gap: 16 }}>
          {Object.entries(AVATARS).map(([kind, src]) => (
            <span key={kind} data-avatar={kind}>
              <UserAvatar
                src={src}
                alt={`Writer ${kind}`}
                name={`Writer ${kind}`}
                className="size-12"
              />
            </span>
          ))}
        </div>
      </section>
      <section data-reader="readit">
        <h2>Read it</h2>
        <ReadIt
          title="Pictures of words"
          doc={article}
          shareLine={null}
          onChoose={nothing}
        />
      </section>
      <section data-reader="writer" className="qt-write">
        <h2>Writing editor</h2>
        <WritingSurface
          initial={article}
          editable
          onChange={nothing}
          onParsed={nothing}
          onReady={nothing}
          onLink={nothing}
          onImageFile={nothing}
          onUploadPicture={nothing}
        />
      </section>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<Fixture />)
