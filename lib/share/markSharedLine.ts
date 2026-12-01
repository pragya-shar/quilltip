/**
 * A shared line drawn in the article's server HTML (`drawSharedLine.ts`),
 * parsed with the same DOM library the reading HTML is written with
 * (`@tiptap/html` on the server renders through happy-dom), with scripts
 * and every load switched off. Server only: the share page's server
 * component calls it.
 */
import { Window } from 'happy-dom'
import { drawSharedLine } from './drawSharedLine'

export function markSharedLine(
  html: string,
  line: { startOffset: number; endOffset: number; text: string }
): string | null {
  const window = new Window({
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
      disableComputedStyleRendering: true,
    },
  })
  try {
    return drawSharedLine(window.document as unknown as Document, html, line)
  } catch {
    return null
  } finally {
    void window.happyDOM.abort()
    window.happyDOM.close()
  }
}
