import { firstTipWriter } from '@/shell/firstTip'
import type { TipIntent } from './flow'
import {
  NewcomerError,
  type PhoneServices,
  type PreparedPhone,
} from './services'

export type PhoneKind = 'own' | 'renew'

/** A neutral line under the primary: what stopped it; nothing was sent. */
export type PhoneNote = 'cancelled' | 'network'

export type PhoneView =
  | { name: 'preparing' }
  | { name: 'ready'; note: PhoneNote | null }
  /** The passkey prompt is up. */
  | { name: 'approving' }
  /** The sheet is closed; the bar shows the rest. */
  | { name: 'away' }

type Ui = { open(intent: TipIntent): void; close(): void }
type Listener = () => void

/**
 * One approval on a phone that cannot tip yet:
 * - 'own' (money the reader added, a new phone, "Approve and tip $1"): the
 *   press consents to the tip too, so once the approval lands the bar sends
 *   that tip, as after a newcomer's first account.
 * Practice money on a new phone needs no approval (practiceHere.ts).
 * - 'renew' ("Renew", the practice money's key here ended): renewal never
 *   sends a tip; the next tip is its own tap.
 * The passkey prompt is called inside the tap, before anything is awaited.
 */
export function createPhoneFlow(deps: {
  services: PhoneServices
  ui: Ui
  mark?: (name: string) => void
}) {
  const { services, ui } = deps
  const mark = deps.mark ?? (() => {})
  let view: PhoneView = { name: 'preparing' }
  let kind: PhoneKind = 'own'
  let intent: TipIntent | null = null
  let prepared: PreparedPhone | null = null
  let runId = 0
  const listeners = new Set<Listener>()
  const set = (next: PhoneView) => {
    view = next
    listeners.forEach((listener) => listener())
  }
  const id = () => `this-phone-${runId}`

  /** A fresh request; `note` says what stopped the last one. */
  const prepare = (next: PhoneKind, note: PhoneNote | null = null) => {
    const run = ++runId
    set(note ? { name: 'ready', note } : { name: 'preparing' })
    services.preparePhone(next).then(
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
    kind: () => kind,

    open(next: { kind: PhoneKind; intent: TipIntent }) {
      if (view.name === 'approving') return
      kind = next.kind
      intent = next.intent
      prepared = null
      prepare(kind)
    },

    /** The primary. Call it from the tap handler, directly. */
    approve() {
      if (view.name !== 'ready') return
      if (!prepared) {
        // No answer when the sheet opened: this press asks again.
        prepare(kind)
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
          set({ name: 'away' })
          ui.close()
          const tip = kind === 'own' ? intent : null
          if (tip)
            // The bar: "Sending $1" while the approval lands.
            firstTipWriter.set({
              phase: 'opening',
              id: id(),
              articleId: tip.articleId,
              passage: tip.passage,
              amount: tip.amount,
              detail: '',
            })
          services.submitPhone(signed).then(
            () => {
              if (run !== runId || !tip) return
              firstTipWriter.set({
                phase: 'ready',
                id: id(),
                articleId: tip.articleId,
                passage: tip.passage,
                amount: tip.amount,
              })
            },
            () => {
              if (run !== runId) return
              if (tip)
                firstTipWriter.set({
                  phase: 'refused',
                  id: id(),
                  articleId: tip.articleId,
                })
              // Back to the sheet, which says what happened.
              prepare(kind, 'network')
              if (intent) ui.open(intent)
            }
          )
        },
        (error) => {
          if (run !== runId) return
          const cancelled =
            error instanceof NewcomerError && error.kind === 'cancelled'
          // A fresh request for the next press; the note says what
          // stopped this one.
          prepare(kind, cancelled ? 'cancelled' : 'network')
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
