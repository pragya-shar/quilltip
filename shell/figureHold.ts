/**
 * A hold on the balance figures, plugged in by whatever needs one: a
 * newcomer's first tip holds them while it is on its way (shell/firstTip.ts
 * plugs in when it loads). Until then nothing holds, and this is all a
 * page's first load carries of it.
 */
type Listener = () => void

let held: () => boolean = () => false
const listeners = new Set<Listener>()
const changed = () => listeners.forEach((listener) => listener())

export const figureHold = {
  held: () => held(),
  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  /** Plugs in the one hold source, told of each change by `subscribe`. */
  plug(source: () => boolean, subscribe: (listener: Listener) => unknown) {
    held = source
    subscribe(changed)
    changed()
  },
}
