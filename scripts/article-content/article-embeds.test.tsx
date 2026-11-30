// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { vi } from 'vitest'
import {
  YOUTUBE_EMBED,
  safeYoutubeSrc,
  youtubeId,
} from '../../lib/tiptap/sanitizeReadingDoc'
import {
  EMBED,
  ID,
  doc,
  inspect,
  paragraph,
  readIt,
  readers,
  readingPage,
  video,
  withDeployment,
  writingEditor,
} from './readers'

beforeEach(withDeployment)
afterEach(() => vi.unstubAllEnvs())

describe('video embeds (#615)', () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`, ID],
    [`https://youtube.com/watch?v=${ID}&t=30s`, ID],
    [`https://m.youtube.com/watch?v=${ID}`, ID],
    [`https://youtu.be/${ID}?si=abc`, ID],
    [`https://www.youtube.com/embed/${ID}?autoplay=1&mute=1`, ID],
    [`https://www.youtube-nocookie.com/embed/${ID}`, ID],
    [`https://www.youtube.com/shorts/${ID}`, ID],
    [`https://www.youtube.com/live/${ID}`, ID],
    [' https://youtu.be/' + ID + ' ', ID],
    // Only https, on the listed hosts: no other scheme or host.
    [`http://www.youtube.com/v/${ID}`, null],
    [`https://music.youtube.com/watch?v=${ID}`, null],
    // A video played from a playlist is that video.
    [`https://www.youtube.com/embed/${ID}?list=PL${ID}`, ID],
    [`https://www.youtube.com/watch?v=${ID}&list=PL${ID}`, ID],
    // A playlist, a channel or its stream is not a video: the embed paths
    // whose eleven letters sit where an id goes are not ids.
    [`https://www.youtube.com/embed/videoseries?list=PL${ID}`, null],
    [`https://www.youtube-nocookie.com/embed/videoseries?list=PL${ID}`, null],
    [`https://www.youtube.com/watch?v=videoseries`, null],
    [`https://www.youtube.com/embed/live_stream?channel=UC${ID}`, null],
    [`https://www.youtube.com/playlist?list=PL${ID}`, null],
    [`https://www.youtube.com/@channel`, null],
    [`https://www.youtube.com/watch?v=${ID}x`, null],
    [`https://www.youtube.com/watch?v=short`, null],
    [`https://www.youtube.com/embed/${ID}/extra`, null],
    [`https://youtube.com-x.example/embed/${ID}`, null],
    [`https://evil.example/embed/${ID}`, null],
    [`https://user@www.youtube.com/embed/${ID}`, null],
    [`https://www.youtube.com:8443/embed/${ID}`, null],
    [`javascript:alert(1)//www.youtube.com/embed/${ID}`, null],
    [`//www.youtube.com/embed/${ID}`, null],
    [42, null],
    [null, null],
  ])('youtubeId(%j) is %j', (src, id) => {
    expect(youtubeId(src)).toBe(id)
  })

  it('the embed address is the id on the no-cookie host, with nothing else kept', () => {
    expect(
      safeYoutubeSrc(`https://www.youtube.com/embed/${ID}?autoplay=1`)
    ).toBe(EMBED)
    expect(safeYoutubeSrc(`https://youtu.be/${ID}?t=30`)).toBe(EMBED)
    expect(safeYoutubeSrc('https://evil.example/')).toBeNull()
  })

  it('the reading pattern takes a video id and no playlist or stream path', () => {
    expect(YOUTUBE_EMBED.test(EMBED)).toBe(true)
    for (const word of ['videoseries', 'live_stream'])
      expect(
        YOUTUBE_EMBED.test(`https://www.youtube-nocookie.com/embed/${word}`),
        word
      ).toBe(false)
  })

  // A playlist (its page and its embed address) and an address on another
  // host: none of them is a video.
  const stored = doc(
    paragraph('Two videos.'),
    video(`https://www.youtube.com/embed/${ID}?autoplay=1&mute=1&loop=1`),
    video(`https://youtu.be/${ID}`, { start: 30, width: '1px' }),
    video(`https://www.youtube.com/playlist?list=PL${ID}`),
    video(`https://www.youtube.com/embed/videoseries?list=PL${ID}`),
    video('https://evil.example/embed/x')
  )

  it.each(readers)(
    '%s rebuilds a stored embed address and renders no player without a video id',
    (_, render) => {
      const seen = inspect(render(stored))
      expect(seen.frames).toEqual([
        { src: EMBED, width: '640' },
        { src: EMBED, width: '640' },
      ])
      // No frame from any other address, and no stored size or start.
      expect(seen.html).not.toMatch(
        /evil\.example|list=|videoseries|autoplay|start=/
      )
    }
  )

  it('the reading page and Read it render the same body', () => {
    expect(readIt(stored)).toBe(readingPage(stored))
  })

  it('the writing editor shows each video as a labelled block, with the address a reader gets', () => {
    const { shown, saved } = writingEditor(stored)
    const seen = inspect(shown)
    // No player while writing.
    expect(seen.frames).toEqual([])
    const blocks = [...shown.matchAll(/data-src="([^"]*)"/g)].map((m) => m[1])
    expect(blocks).toEqual([EMBED, EMBED, '', '', ''])
    expect(shown).not.toMatch(/evil\.example|autoplay/)
    // A loaded draft keeps what it stored; the published reading form is
    // made from it at publish (`write.publish`).
    const videos = (saved.content ?? []).filter((n) => n.type === 'youtube')
    expect(videos).toHaveLength(5)
  })

  it('a pasted player keeps only the address rebuilt from its id, and a player from another host is dropped', () => {
    const { shown, saved } = writingEditor(
      `<p>Pasted.</p><div data-youtube-video=""><iframe src="https://www.youtube.com/embed/${ID}?autoplay=1&amp;start=30"></iframe></div>` +
        '<div data-youtube-video=""><iframe src="https://evil.example/embed/x"></iframe></div>'
    )
    const videos = (saved.content ?? []).filter((n) => n.type === 'youtube')
    expect(videos.map((n) => n.attrs?.src)).toEqual([EMBED])
    expect(shown).not.toMatch(/evil\.example|autoplay|start=/)
  })

  it('no reading path imports @tiptap/extension-youtube', () => {
    const root = join(__dirname, '../..')
    for (const file of [
      'lib/tiptap/readingExtensions.ts',
      'lib/tiptap/renderReadingHtml.ts',
      'lib/tiptap/sanitizeReadingDoc.ts',
      'components/read/ArticleView.tsx',
      'components/write/editor/ReadIt.tsx',
      'lib/editor/extensions/readingNodes.ts',
    ]) {
      const source = readFileSync(join(root, file), 'utf8')
      expect(source, file).not.toMatch(
        /from '(@tiptap\/extension-youtube|[^']*\/youtubeExtension)'/
      )
    }
  })
})
