import { animate } from 'motion'
import { lineBand, lineBoxes, type LineBand } from '../../../system/lineMotion'

/**
 * Ink on the sentence, in two coats. The wash is the press: pale, at once,
 * under the finger's own speed. The band and the flood are the system's
 * (`lineBand`): full marker is money that has arrived, so only an accepted
 * tip gets it. The text never moves.
 */
export type Ink = {
  /** The wash at this share of the line, with no motion: a drag. */
  set(share: number): void
  /** The wash springs here from where it is, at this speed (shares/s). */
  to(share: number, velocity?: number): void
  /** The wait, drawn along the foot of the line. */
  wait(ms: number): void
  /** Back off the page: refused, or let go. */
  lift(): void
  destroy(): void
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export function inkOn(mark: HTMLElement, column: HTMLElement): Ink {
  const layer = document.createElement('span')
  layer.className = 'tm-wash'
  layer.setAttribute('aria-hidden', 'true')
  column.append(layer)
  let share = 0
  let band: LineBand | null = null
  let running: { stop(): void } | null = null
  let boxes: { el: HTMLElement; before: number; width: number }[] = []
  let total = 1

  const paint = () => {
    for (const { el, before, width } of boxes) {
      const reach = Math.min(1, Math.max(0, (share * total - before) / width))
      el.style.transform = `scaleX(${reach})`
    }
  }
  const measure = () => {
    layer.replaceChildren()
    const bleed = 0.14 * parseFloat(getComputedStyle(mark).fontSize)
    let before = 0
    boxes = lineBoxes([mark], column).map((box) => {
      const el = document.createElement('span')
      const width = box.width + 2 * bleed
      el.style.cssText = `top:${box.top - bleed}px;left:${box.left - bleed}px;width:${width}px;height:${box.height + 2 * bleed}px`
      layer.append(el)
      const entry = { el, before, width }
      before += width
      return entry
    })
    total = before || 1
    paint()
  }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(column)

  const ink: Ink = {
    set(next) {
      running?.stop()
      share = next
      paint()
    },
    to(next, velocity = 0) {
      running?.stop()
      if (still()) {
        // No travel: the whole wash fades in or out where it lies.
        share = 1
        paint()
        layer.style.opacity = next > 0 ? '1' : '0'
        return
      }
      layer.style.opacity = '1'
      running = animate(share, next, {
        type: 'spring',
        bounce: 0,
        // A long line takes a little longer; a short one is a flick.
        visualDuration: next === 0 ? 0.22 : 0.26 + 0.035 * boxes.length,
        velocity,
        onUpdate: (value) => {
          share = value
          paint()
        },
      })
    },
    wait(ms) {
      band?.remove()
      band = lineBand([mark], column, {
        ms,
        bleed: 0.14 * parseFloat(getComputedStyle(mark).fontSize),
      })
    },
    lift() {
      band?.remove()
      band = null
      ink.to(0)
    },
    destroy() {
      running?.stop()
      observer.disconnect()
      band?.remove()
      layer.remove()
    },
  }
  return ink
}
