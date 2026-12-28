import {
  flowNext,
  FLOW_START,
  type Flow,
  type FlowEvent,
  type Goal,
  type Look,
} from './flow'
import {
  askKey,
  isNamed,
  standing,
  standingId,
  type Ask,
  type Made,
  type Prepared,
} from './prepared'
import { screenOf, wantedBy, type Does } from './screens'
import type { PasskeysSource } from './source'
import type { MyPasskeys } from '@/lib/passkey/backupAnswers'

/**
 * One open sheet: its state, and the requests that run for it. It stands
 * outside React, so a press is held against the state of that moment and not
 * against what was drawn last. A second press before the page is drawn again
 * finds the first one.
 *
 * Whatever leaves the state without an approval is let go at the server, and an
 * answer that comes after its screen was left never enters it.
 */
export function createSheet(source: PasskeysSource, first: MyPasskeys) {
  let mine = first
  let flow = flowNext(FLOW_START, { type: 'read', passkeys: first })
  /** Ends the prompt or the read that `flow.busy` names. */
  let running: AbortController | null = null
  /** What the button of the present screen needs is on its way. */
  let asking: { key: string; stop: AbortController } | null = null
  const listeners = new Set<() => void>()

  const wanted = (): Ask | null =>
    flow.busy ? null : wantedBy(screenOf(mine, flow))

  /** What stood for a state or an answer, and does not stand for this one. */
  function letGo(was: { held?: Prepared | null; made?: Made | null }) {
    const kept = new Set(standing(flow).map(standingId))
    for (const it of standing(was))
      if (!kept.has(standingId(it))) source.letGo(it)
  }

  function send(event: FlowEvent) {
    const was = flow
    flow = flowNext(flow, event)
    const ask = wanted()
    const key = ask && askKey(ask)
    if (asking && asking.key !== key) {
      asking.stop.abort()
      asking = null
    }
    // A prepared change ends with the screen that names it. A challenge
    // changes nothing on the account, and is used by the next screen that asks
    // for one.
    if (
      !flow.busy &&
      flow.held &&
      'change' in flow.held &&
      askKey(flow.held) !== key
    )
      flow = { ...flow, held: null }
    letGo(was)
    listeners.forEach((tell) => tell())
  }

  function stop() {
    running?.abort()
    asking?.stop.abort()
    running = asking = null
  }

  function go(to: Goal) {
    stop()
    send({ type: 'go', to, passkeys: mine })
  }

  async function look(at: Look) {
    if (flow.busy) return
    const { signal } = (running = new AbortController())
    send({ type: 'look', at })
    const looked = await source.look(at, signal)
    if (signal.aborted) letGo(looked)
    else send({ type: 'looked', ...looked })
  }

  async function press(held: Prepared | null) {
    // The button opens a prompt for the very thing its screen was drawn with,
    // or does nothing.
    if (flow.busy || !held || held !== flow.held) return
    const { step } = held
    const { signal } = (running = new AbortController())
    send({ type: 'press', step })
    // In the press itself: the prompt opens only there.
    const result = isNamed(held, mine)
      ? await source.press(held, signal)
      : ({
          end: 'answered',
          answer: { kind: 'retry_now', lostStillWorks: false },
        } as const)
    if (!signal.aborted) send({ type: 'end', step, result })
    else if (result.end === 'next') letGo(result)
  }

  return {
    subscribe(tell: () => void) {
      listeners.add(tell)
      return () => void listeners.delete(tell)
    },
    flow: (): Flow => flow,
    /** The server's word of now. */
    read(next: MyPasskeys) {
      mine = next
      send({ type: 'read', passkeys: next })
    },
    act(does: Extract<Does, { go: Goal } | { look: Look } | { press: Ask }>) {
      if ('go' in does) go(does.go)
      else if ('look' in does) void look(does.look)
      else void press(does.held)
    },
    look,
    /** Gets what the button of the present screen needs. */
    async prepare() {
      const ask = wanted()
      if (!ask || asking) return
      const key = askKey(ask)
      const { held } = flow
      const own = (asking = { key, stop: new AbortController() })
      const { signal } = own.stop
      const result = await source.ready(
        ask,
        held && askKey(held) === key ? held : null,
        signal
      )
      if (signal.aborted) {
        if ('held' in result) letGo(result)
        return
      }
      asking = null
      // What is held stays good until its end, whatever is said before that.
      if ('answer' in result && flow.held?.until) return
      send({ type: 'ready', step: ask.step, result })
    },
    /** What is held ran out. */
    lapse: () => send({ type: 'lapsed' }),
    /** The sheet went away: one that is opened again starts with nothing of
     * this one. */
    leave() {
      stop()
      send({ type: 'left' })
    },
  }
}
export type Sheet = ReturnType<typeof createSheet>
