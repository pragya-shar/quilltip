import {
  NewcomerError,
  type PhoneServices,
  type PreparedPhone,
} from './services'

/** A neutral line under the primary: what stopped it; nothing was sent. */
export type PhoneNote = 'cancelled' | 'network'

export type PhoneView =
  | { name: 'preparing' }
  | { name: 'ready'; note: PhoneNote | null }
  /** The passkey prompt is up, then the new key is being registered. */
  | { name: 'approving' }
  /** Renewed; the sheet is closed. */
  | { name: 'away' }

type Ui = { close(): void }
type Listener = () => void

/**
 * Renewal: this phone's key for the practice money ended. One passkey
 * prompt from "Renew" registers a new one. It never sends a tip; the
 * next tip is its own tap. (A new phone needs no approval for practice
 * money: practiceHere.ts. Money the reader added is Add money's quick
 * tips set-up.) The prompt is called inside the tap, before anything is
 * awaited.
 */
export function createPhoneFlow(deps: {
  services: PhoneServices
  ui: Ui
  mark?: (name: string) => void
}) {
  const { services, ui } = deps
  const mark = deps.mark ?? (() => {})
  let view: PhoneView = { name: 'preparing' }
  let prepared: PreparedPhone | null = null
  let runId = 0
  const listeners = new Set<Listener>()
  const set = (next: PhoneView) => {
    view = next
    listeners.forEach((listener) => listener())
  }

  /** A fresh request; `note` says what stopped the last one. */
  const prepare = (note: PhoneNote | null = null) => {
    const run = ++runId
    set(note ? { name: 'ready', note } : { name: 'preparing' })
    services.preparePhone().then(
      (answer) => {
        if (run !== runId) return
        prepared = answer
        set({ name: 'ready', note })
      },
      () => {
        if (run !== runId) return
        set({ name: 'ready', note: 'network' })
      }
    )
  }

  return {
    get: () => view,
    subscribe(listener: Listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    open() {
      if (view.name === 'approving') return
      prepared = null
      prepare()
    },

    /** The primary. Call it from the tap handler, directly. */
    approve() {
      if (view.name !== 'ready') return
      if (!prepared) {
        // No answer when the sheet opened: this press asks again.
        prepare()
        return
      }
      const used = prepared
      prepared = null
      const run = ++runId
      // The passkey prompt: first, with nothing awaited before it.
      const signing = services.approvePhone(used)
      set({ name: 'approving' })
      signing.then(
        (signed) => {
          if (run !== runId) return
          mark('qt:this-phone:approved')
          services.submitPhone(signed).then(
            () => {
              if (run !== runId) return
              set({ name: 'away' })
              ui.close()
            },
            () => {
              if (run !== runId) return
              // The sheet is still open: it says nothing was sent.
              prepare('network')
            }
          )
        },
        (error) => {
          if (run !== runId) return
          const cancelled =
            error instanceof NewcomerError && error.kind === 'cancelled'
          // A fresh request for the next press; the note says what
          // stopped this one.
          prepare(cancelled ? 'cancelled' : 'network')
        }
      )
    },

    /** The sheet closed (Not now, Close, Escape). */
    dismiss() {
      if (view.name === 'away' || view.name === 'approving') return
      runId += 1
      set({ name: 'preparing' })
    },
  }
}

export type PhoneFlow = ReturnType<typeof createPhoneFlow>
