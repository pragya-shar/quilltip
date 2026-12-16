import { useCallback, useEffect, useState } from 'react'
import { Panel, type Setup } from './Panel'
import { Picker } from './Picker'
import { Stage } from './Stage'

const NAMES = ['Stroke', 'Card', 'Key']
const query = new URLSearchParams(location.search)
const read = <T extends string>(key: string, fallback: T) =>
  (query.get(key) as T | null) ?? fallback

/** The live picker over the three directions. `?bare=1` leaves the picker and
 * the panel out, for captures. */
export function Harness() {
  const [variant, setVariant] = useState(
    Math.min(NAMES.length, Math.max(1, Number(query.get('v')) || 1)) - 1
  )
  const [round, setRound] = useState(0)
  const [setup, setSetup] = useState<Setup>({
    payer: read('payer', 'guest'),
    outcome: read('outcome', 'sent'),
    theme: read('theme', 'light'),
    speed: read('speed', '1'),
  })
  const keep = (key: string, value: string) => {
    const url = new URL(location.href)
    url.searchParams.set(key, value)
    history.replaceState(null, '', url)
  }
  const pick = useCallback((index: number) => {
    setVariant(index)
    keep('v', String(index + 1))
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = setup.theme
  }, [setup.theme])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const number = Number(event.key)
      if (number >= 1 && number <= NAMES.length) pick(number - 1)
      else if (event.key === 'ArrowRight') pick((variant + 1) % NAMES.length)
      else if (event.key === 'ArrowLeft')
        pick((variant + NAMES.length - 1) % NAMES.length)
      else if (event.key.toLowerCase() === 'r') setRound((now) => now + 1)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [variant, pick])
  return (
    <>
      <Stage
        key={`${variant} ${round} ${setup.payer} ${setup.outcome} ${setup.speed}`}
        variant={variant}
        setup={setup}
      />
      {query.get('bare') === '1' ? null : (
        <>
          <Picker
            names={NAMES}
            current={variant}
            onPick={pick}
            onReplay={() => setRound((now) => now + 1)}
          />
          <Panel
            setup={setup}
            onChange={(key, value) => {
              setSetup((now) => ({ ...now, [key]: value }))
              keep(key, value)
            }}
          />
        </>
      )}
    </>
  )
}
