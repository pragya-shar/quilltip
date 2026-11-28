/**
 * The motion of a tipped line, drawn outside its text so the text never
 * moves: a band in the bottom of each line box that grows in reading
 * order while a tip is on its way, and the flood that raises it to full
 * marker the moment the tip is accepted. Any surface that draws lines can
 * use it: `LineOverlay` (React marks) and a page that wraps server text in
 * its own marks.
 *
 *   const band = lineBand(markElements, column, { ms: 4000 })
 *   // ...accepted:
 *   band.flood()   // then show the mark's own fill and its check
 *   // ...refused or left:
 *   band.remove()
 *
 * Every part is a transform or an opacity, on its own element:
 * - the band grows by `scaleX`, one line box after another, over `ms`,
 *   then holds full (it does not pretend to know the end);
 * - the flood is `scaleY` from the band's share to the whole line box,
 *   `--qt-flood-delay` after acceptance and `--qt-flood-step` apart in
 *   reading order, over `--qt-dur-stroke`;
 * - with reduced motion, neither travels: the band shows at once, and the
 *   flood is a cross-fade to full marker (`--qt-dur-crossfade`).
 * The bars are `aria-hidden`; the words ("Sending $1", "Sent $1") carry
 * the meaning.
 */

export type LineBand = {
  /** Raises every bar to full marker. Resolves when the last one is full. */
  flood(): Promise<void>
  /** Takes the bars away (a refusal, a cancel, the line left). */
  remove(): void
  /** The bars, for tests. */
  readonly bars: readonly HTMLElement[]
}

type Rect = { top: number; left: number; width: number; height: number }

/** Line boxes of these elements, relative to `container`, in reading order. */
export function lineBoxes(
  marks: readonly Element[],
  container: Element
): Rect[] {
  const base = container.getBoundingClientRect()
  return marks
    .flatMap((mark) => Array.from(mark.getClientRects()))
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({
      top: r.top - base.top,
      left: r.left - base.left,
      width: r.width,
      height: r.height,
    }))
}

function reducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** A CSS time token as milliseconds ("260ms", "0.2s"). */
function tokenMs(el: Element, name: string, fallback: number): number {
  const raw = getComputedStyle(el).getPropertyValue(name).trim()
  if (!raw) return fallback
  const n = parseFloat(raw)
  if (Number.isNaN(n)) return fallback
  return raw.endsWith('ms') ? n : raw.endsWith('s') ? n * 1000 : n
}

/**
 * Draws the band under `marks`, inside `container` (positioned; the bars
 * are absolutely placed in it, behind the text).
 */
export function lineBand(
  marks: readonly HTMLElement[],
  container: HTMLElement,
  options: {
    ms: number
    /** How far the mark's own fill bleeds past its text (px), so the
     * bars cover exactly what the fill will: no step when it takes over. */
    bleed?: number
    /** When the wait began (`performance.now()`), if before this call:
     * the band picks up where it would be, never restarting. */
    startedAt?: number
  }
): LineBand {
  const layer = document.createElement('span')
  layer.className = 'qt-line-motion'
  layer.setAttribute('aria-hidden', 'true')
  container.append(layer)
  let bars: HTMLElement[] = []
  let flooded = false
  // Measured once: a redraw on resize keeps the animation where it is.
  const elapsed =
    options.startedAt === undefined
      ? 0
      : Math.max(0, performance.now() - options.startedAt)

  const draw = () => {
    const bleed = options.bleed ?? 0
    const rects = lineBoxes(marks, container).map((r) => ({
      top: r.top - bleed,
      left: r.left - bleed,
      width: r.width + 2 * bleed,
      height: r.height + 2 * bleed,
    }))
    const total = rects.reduce((sum, r) => sum + r.width, 0) || 1
    let before = 0
    const next = rects.map((r, index) => {
      const bar = bars[index] ?? document.createElement('span')
      bar.className = 'qt-line-motion__bar'
      bar.style.top = `${r.top}px`
      bar.style.left = `${r.left}px`
      bar.style.width = `${r.width}px`
      bar.style.height = `${r.height}px`
      // Each line box's share of the wait, in reading order.
      bar.style.setProperty(
        '--qt-band-ms',
        `${Math.round((options.ms * r.width) / total)}ms`
      )
      bar.style.setProperty(
        '--qt-band-at',
        `${Math.round((options.ms * before) / total - elapsed)}ms`
      )
      bar.style.setProperty('--qt-flood-i', String(index))
      before += r.width
      if (!bar.isConnected) layer.append(bar)
      return bar
    })
    for (const extra of bars.slice(next.length)) extra.remove()
    bars = next
    layer.style.setProperty('--qt-flood-lines', String(bars.length))
  }
  draw()
  // The column can change width (rotation, a font arriving): the bars
  // follow; their animation keeps its place.
  const observer =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(draw)
  observer?.observe(container)
  let alive = true
  void document.fonts?.ready.then(() => {
    if (alive) draw()
  })

  return {
    get bars() {
      return bars
    },
    flood() {
      if (flooded || !alive) return Promise.resolve()
      flooded = true
      // Bars made in this same task have no style yet, and a transition
      // needs one to start from: read it first.
      for (const bar of bars) void getComputedStyle(bar).transform
      layer.setAttribute('data-flood', '')
      const reduced = reducedMotion()
      const ms = reduced
        ? tokenMs(layer, '--qt-dur-crossfade', 200)
        : tokenMs(layer, '--qt-flood-delay', 120) +
          tokenMs(layer, '--qt-dur-stroke', 260) +
          tokenMs(layer, '--qt-flood-step', 40) * Math.max(0, bars.length - 1)
      return new Promise((resolve) => setTimeout(resolve, ms))
    },
    remove() {
      alive = false
      observer?.disconnect()
      layer.remove()
    },
  }
}

/**
 * The band (or the flood) for a passage mark, as `LineOverlay` asks for it:
 * its length from the hold (`--qt-dur-hold`) unless `bandMs` says, the
 * mark's bleed from `--qt-mark-bleed`, and the line count on the mark and
 * its check, so their fill waits for the flood (`data-fresh`). Marks
 * `marker` `data-motion-ready` once drawn. Here, not in `LineOverlay`, so
 * it loads with the motion and not with every reading page.
 */
export function markBand(
  marker: HTMLElement,
  mark: HTMLElement,
  column: HTMLElement,
  options: { flood: boolean; bandMs?: number; startedAt: number }
): LineBand {
  const holdMs =
    parseFloat(getComputedStyle(column).getPropertyValue('--qt-dur-hold')) ||
    3000
  const style = getComputedStyle(mark)
  const bleedEm = parseFloat(style.getPropertyValue('--qt-mark-bleed'))
  const band = lineBand([mark], column, {
    ms: options.flood ? 0 : (options.bandMs ?? holdMs),
    bleed: Number.isFinite(bleedEm) ? bleedEm * parseFloat(style.fontSize) : 0,
    startedAt: options.startedAt,
  })
  const lines = String(band.bars.length)
  mark.style.setProperty('--qt-flood-lines', lines)
  const check = mark.nextElementSibling as HTMLElement | null
  if (check?.classList.contains('qt-mark__check'))
    check.style.setProperty('--qt-flood-lines', lines)
  marker.setAttribute('data-motion-ready', '')
  if (options.flood) void band.flood()
  return band
}
