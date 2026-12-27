'use client'

import { ActivityRow } from '@/system/components/ActivityRow'
import { Icon } from '@/system/components/Icon'
import { TextLink } from '@/system/components/TextLink'
import { AddIcon, WithdrawIcon } from '@/system/icons'
import type { MoneyMove, MoneyMoves } from '@/lib/pocket/moves'
import { usePocketSource } from '@/lib/pocket/source'
import { formatExactAmount } from '@/lib/tokens/exact'
import { recordHref, whenShort } from './copy'

const ID = 'pocket-activity-moves'

/** What each move is called, and the way it went. */
const KINDS = {
  practice: { name: 'Practice money', icon: AddIcon, direction: 'in' },
  added: {
    name: 'Money added',
    icon: AddIcon,
    direction: 'in',
    way: 'from your wallet',
  },
  withdrawn: {
    name: 'Balance withdrawn',
    icon: WithdrawIcon,
    direction: 'out',
    way: 'to your wallet',
  },
  earnings: {
    name: 'Earnings withdrawn',
    icon: WithdrawIcon,
    direction: 'out',
    way: 'to your wallet',
  },
} as const

const kindOf = (move: MoneyMove) =>
  Object.hasOwn(KINDS, move.kind)
    ? KINDS[move.kind as keyof typeof KINDS]
    : null

/**
 * Money that came into the balance, and what went from it and from earnings
 * to the wallet, below the tips and apart from them. Each line is one
 * transaction with its exact amount, its day and its public record, so there
 * is no second receipt to open. Dollars are stated only where the money was
 * given in dollars. With no rows there is no title either.
 */
export function MoneyMovesList({
  moves,
  level,
  now,
}: {
  /** Null from a server that lists none; absent while there is no answer. */
  moves: MoneyMoves | null | undefined
  level: 3 | 4
  now: number
}) {
  const { format } = usePocketSource()
  const rows = (moves?.newest ?? []).flatMap((move) => {
    const kind = kindOf(move)
    return kind ? [{ move, kind }] : []
  })
  if (rows.length === 0) return null
  const Title = level === 3 ? 'h3' : 'h4'
  return (
    <section className="qt-pocket__list" aria-labelledby={ID}>
      <Title id={ID} className="qt-pocket__list-title">
        Money in and out
      </Title>
      <ul className="qt-pocket__rows" data-role="moves">
        {rows.map(({ move, kind }) => {
          const exact = formatExactAmount(move.baseUnits, move.token)
          return (
            <li key={move.id}>
              <ActivityRow
                lead={
                  <span className="qt-pocket__glyph">
                    <Icon icon={kind.icon} size={20} />
                  </span>
                }
                name={kind.name}
                amount={
                  move.cents === null
                    ? undefined
                    : { cents: move.cents, display: format.money(move.cents) }
                }
                direction={kind.direction}
                status="done"
                detail={
                  'way' in kind && move.token ? `${exact} ${kind.way}` : exact
                }
                time={move.at === null ? undefined : whenShort(move.at, now)}
                action={
                  <TextLink
                    href={recordHref(move.txHash)}
                    className="qt-pocket__record"
                    external
                  >
                    Public record
                    <span className="qt-visually-hidden">
                      {' '}
                      of {kind.name.toLowerCase()}, {exact}
                    </span>
                  </TextLink>
                }
              />
            </li>
          )
        })}
      </ul>
      {moves?.more ? (
        <p className="qt-pocket__fine">Older ones are not listed here.</p>
      ) : null}
    </section>
  )
}
