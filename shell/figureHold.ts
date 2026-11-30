/**
 * The hold on the bar's account slot while a newcomer's first tip opens its
 * account: one attribute on the root element, which shell/shell.css reads
 * (the slot keeps its width and shows nothing, and nothing in it can be
 * pressed or focused). Loaded with the first tip's store
 * (shell/firstTip.ts), so a page's first load carries none of it.
 */
type Listener = () => void

export const FIGURE_HELD_ATTR = 'data-figure-held'

let held: () => boolean = () => false

const apply = () => {
  if (typeof document === 'undefined') return
  document.documentElement.toggleAttribute(FIGURE_HELD_ATTR, held())
}

export const figureHold = {
  held: () => held(),
  /** Plugs in the one hold source, told of each change by `subscribe`. */
  plug(source: () => boolean, subscribe: (listener: Listener) => unknown) {
    held = source
    subscribe(apply)
    apply()
  },
}
