// The read suite's stand-in for the tip bar's money-layer loader: the real
// module, after a delay or not at all, by `?tipbar=`:
// - `delay-<ms>`: loads after that many milliseconds;
// - `hold`: loads when the test calls `window.loadReadFixtureTip()`;
// - `fail`, `fail-<ms>`: the load fails once (after that many milliseconds);
//   Try again then loads it;
// - `hold-fail`: that one failure comes when the test calls
//   `window.loadReadFixtureTip()`;
// - `breaks`: loads, and throws while it draws when the test calls
//   `window.breakReadFixtureTip()`; Try again then draws it whole.
import { createElement, useEffect, useState } from 'react'
import type { LiveTipModule } from '../../../components/read/liveTipLoader'
import type { LiveTipProps } from '../../../components/read/LiveTip'

export type { LiveTipModule }

declare global {
  interface Window {
    loadReadFixtureTip?: () => void
    breakReadFixtureTip?: () => void
  }
}

const setting = new URLSearchParams(location.search).get('tipbar') ?? ''
const released = setting.startsWith('hold')
  ? new Promise<void>((resolve) => {
      window.loadReadFixtureTip = resolve
    })
  : undefined
let failures = setting.startsWith('fail') || setting === 'hold-fail' ? 1 : 0
let breaks = setting === 'breaks'

/** The real layer, until the test has it throw. */
const breaking = ({ LiveTip }: LiveTipModule): LiveTipModule => ({
  LiveTip: function BreakingTip(props: LiveTipProps) {
    const [broken, setBroken] = useState(false)
    useEffect(() => {
      window.breakReadFixtureTip = () => setBroken(true)
    }, [])
    if (broken) throw new Error('The tip bar broke (fixture)')
    return createElement(LiveTip, props)
  },
})

export const loadLiveTip = async (): Promise<LiveTipModule> => {
  await released
  const delay = /-(\d+)$/.exec(setting)
  if (delay && (failures > 0 || setting.startsWith('delay')))
    await new Promise((r) => setTimeout(r, Number(delay[1])))
  if (failures > 0) {
    failures -= 1
    throw new Error('The tip bar did not load (fixture)')
  }
  const real = await import('../../../components/read/LiveTip')
  if (!breaks) return real
  breaks = false
  return breaking(real)
}
