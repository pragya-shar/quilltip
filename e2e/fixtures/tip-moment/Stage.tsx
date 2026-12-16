import { useLayoutEffect } from 'react'
import { Card } from './Card'
import { Key } from './Key'
import type { Setup } from './Panel'
import { Stroke } from './Stroke'
import { useTipMoment } from './useTipMoment'
import { WalletStandIn } from './WalletStandIn'

const DIRECTIONS = [Stroke, Card, Key]

/** One direction at a time, full size, landed on the line as a shared link
 * lands: its top a third of the way down. */
export function Stage({ variant, setup }: { variant: number; setup: Setup }) {
  const tip = useTipMoment({
    payer: setup.payer,
    outcome: setup.outcome,
    speed: Number(setup.speed),
  })
  const Direction = DIRECTIONS[variant]!
  useLayoutEffect(() => {
    const line = document.querySelector('.tm-line')
    if (!line) return
    window.scrollTo(0, 0)
    window.scrollTo(0, line.getBoundingClientRect().top - innerHeight / 3)
  }, [])
  return (
    <main className="tm" data-direction={variant + 1}>
      <Direction tip={tip} />
      <WalletStandIn tip={tip} />
    </main>
  )
}
