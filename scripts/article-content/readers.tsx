// Shared by the article content tests: the paths that show an article, and
// a DOM summary of what they render.
//
// - the reading page: `renderReadingHtml`, the server HTML of
//   app/(app)/(public)/[username]/[slug] and of the reading view;
// - Read it: Write's own preview of a draft as a reader gets it
//   (components/write/editor/ReadIt);
// - the writing editor: Write's editor with its own schema
//   (`writingExtensions`, as components/write/editor/WritingSurface runs it).
//
// The reader paths depend on the deployment's storage origin: call
// `withDeployment()` in a `beforeEach` (it stubs NEXT_PUBLIC_CONVEX_URL).
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Editor, type JSONContent } from '@tiptap/core'
import { vi } from 'vitest'
import { ReadIt } from '../../components/write/editor/ReadIt'
import { writingExtensions } from '../../lib/editor/writingExtensions'
import { renderReadingHtml } from '../../lib/tiptap/renderReadingHtml'
import { deploymentSources } from '../../lib/tiptap/sanitizeReadingDoc'

export const OWN = 'https://own-deployment-123.convex.cloud'
export const withDeployment = () => vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', OWN)

export const ID = 'dQw4w9WgXcQ'
/** The address the reader rebuilds from a video's id: nothing else kept. */
export const EMBED = `https://www.youtube-nocookie.com/embed/${ID}`
export const video = (src: unknown, attrs: Record<string, unknown> = {}) => ({
  type: 'youtube',
  attrs: { src, ...attrs },
})
export const image = (n: number) => ({
  type: 'resizableImage',
  attrs: { src: `${OWN}/api/storage/${n}`, alt: `image ${n}` },
})
export const paragraph = (text: string): JSONContent => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
})
export const doc = (...content: JSONContent[]): JSONContent => ({
  type: 'doc',
  content,
})

export function inspect(html: string) {
  const root = document.createElement('div')
  root.innerHTML = html
  return {
    frames: [...root.querySelectorAll('iframe')].map((f) => ({
      src: f.getAttribute('src'),
      width: f.getAttribute('width'),
    })),
    /** Video blocks with no player in them. */
    emptyVideos: [...root.querySelectorAll('[data-youtube-video]')].filter(
      (node) => !node.querySelector('iframe')
    ).length,
    images: [...root.querySelectorAll('img')].map((img) =>
      img.getAttribute('src')
    ),
    text: root.textContent,
    html,
  }
}

/** The reading page's body HTML, or '' when it shows its not-available state. */
export function readingPage(content: JSONContent): string {
  return renderReadingHtml(content, deploymentSources()).html ?? ''
}

/** Read it, as Write shows a draft: the body element's HTML. */
export function readIt(content: JSONContent): string {
  const markup = renderToStaticMarkup(
    createElement(ReadIt, {
      title: 'A draft',
      doc: content,
      shareLine: null,
      onChoose: () => {},
    })
  )
  const root = document.createElement('div')
  root.innerHTML = markup
  return root.querySelector('.qt-write__read-body')?.innerHTML ?? ''
}

/** The paths a reader sees: the reading page and Write's Read it. */
export const readers: [string, (content: JSONContent) => string][] = [
  ['reading page', readingPage],
  ['Read it', readIt],
]

/** Write's editor on `content`: what it shows, and what it would save. */
export function writingEditor(content: JSONContent | string, editable = true) {
  const editor = new Editor({
    extensions: writingExtensions({ sources: deploymentSources() }),
    content,
    editable,
  })
  const shown = editor.view.dom.innerHTML
  const saved = editor.getJSON()
  editor.destroy()
  return { shown, saved }
}
