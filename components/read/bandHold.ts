import { rangeAt } from '@/hooks/read/passageOffsets'
import type { LineBand } from '@/system/lineMotion'
import type { PaintedSpan } from './paintPassages'

/**
 * The ink held on one line: the system's pale ink and band (`lineBand`)
 * from the press, while a tip is on its way. One handle lasts from the first
 * hold to the end, whatever happens in between (the account opening, the
 * hand-off, the send): the band never restarts.
 * - `flood()`: the tip was accepted. The band rises to full marker, then
 *   leaves to the line's own tipped fill.
 * - `release()`: refused, dropped or left. The ink lifts off the line.
 * Both are safe to call more than once, and after each other.
 */
export type BandHold = {
  flood(): void
  release(): void
}

type LineMotion = typeof import('@/system/lineMotion')
let motion: LineMotion | null = null
let loading: Promise<LineMotion> | null = null

/** The motion loads on first use, never with the page. */
export function loadMotion(): Promise<LineMotion> {
  loading ??= import('@/system/lineMotion').then((module) => {
    motion = module
    return module
  })
  return loading
}

/** The marks drawn over this span (chosen, kept or tipped). */
export function marksOver(root: HTMLElement, span: PaintedSpan): HTMLElement[] {
  if (span.endOffset <= span.startOffset) return []
  const range = rangeAt(root, span.startOffset, span.endOffset)
  return Array.from(root.querySelectorAll<HTMLElement>('mark.qt-mark')).filter(
    (mark) => range.intersectsNode(mark)
  )
}

/**
 * Holds the band under `span` in the reading column `root` (positioned).
 * Null when the span has no mark drawn: the caller works as without one.
 * `ms`: how long the band takes to cross the line (the expected wait);
 * by default the hold's own length (`--qt-dur-hold`).
 */
export function holdBandIn(
  root: HTMLElement,
  span: PaintedSpan,
  options: { ms?: number; load?: () => Promise<LineMotion> } = {}
): BandHold | null {
  let marks = marksOver(root, span)
  if (marks.length === 0) return null
  const startedAt = performance.now()
  const ms =
    options.ms ??
    (parseFloat(getComputedStyle(root).getPropertyValue('--qt-dur-hold')) ||
      3000)
  let band: LineBand | null = null
  let flooding = false
  let ended = false

  const draw = (module: LineMotion) => {
    if (ended) return
    band?.remove()
    const style = getComputedStyle(marks[0]!)
    const bleedEm = parseFloat(style.getPropertyValue('--qt-mark-bleed'))
    band = module.lineBand(marks, root, {
      ms,
      bleed: Number.isFinite(bleedEm)
        ? bleedEm * parseFloat(style.fontSize)
        : 0,
      ink: true,
      // Redrawn after a repaint, the band picks up where it was.
      startedAt,
    })
    // Its layer, just appended to the column, is not text: the reading
    // engine skips it.
    const added = root.lastElementChild
    if (added?.classList.contains('qt-line-motion'))
      added.setAttribute('data-read-skip', '')
  }

  // The painter redraws marks when the lines change (a kept line, a
  // selection settling): the band follows the new marks for the span.
  const observer = new MutationObserver(() => {
    if (ended || flooding || marks.every((m) => m.isConnected)) return
    const next = marksOver(root, span)
    if (next.length === 0) return
    marks = next
    if (motion) draw(motion)
  })
  observer.observe(root, { childList: true, subtree: true })

  const end = (how: 'remove' | 'lift' = 'remove') => {
    if (ended) return
    ended = true
    observer.disconnect()
    band?.[how]()
    band = null
  }

  if (motion) draw(motion)
  else
    void (options.load ?? loadMotion)().then(draw, () => {
      // No motion: the line holds without a band; the words still say it.
    })

  return {
    flood() {
      if (ended || flooding) return
      flooding = true
      observer.disconnect()
      if (!band) return end()
      void band.flood().then(
        () => end(),
        () => end()
      )
    },
    release: () => end('lift'),
  }
}
