'use client'

import { useState } from 'react'
import { ActivityRow } from '@/system/components/ActivityRow'
import { Icon } from '@/system/components/Icon'
import { TextLink } from '@/system/components/TextLink'
import { AddIcon, WithdrawIcon } from '@/system/icons'
import type { MoneyMove, MoneyMoves } from '@/lib/pocket/moves'
import { paidTo } from '@/lib/pocket/paidTo'
import { usePocketSource } from '@/lib/pocket/source'
import { formatExactAmount } from '@/lib/tokens/exact'
import { recordHref, whenShort } from './copy'

const ID = 'pocket-activity-moves'

/** A source that does not say: a wallet account. */
const walletAccount = () => false

/** What each move is called, and the way it went. */
const KINDS = {
  practice: { name: 'Practice money', icon: AddIcon, direction: 'in' },
  added: {
    name: 'Money added',
    icon: AddIcon,
    direction: 'in',
    way: () => 'from your wallet',
  },
  // A person's own money, which only a wallet can add.
  withdrawn: {
    name: 'Balance withdrawn',
    icon: WithdrawIcon,
    direction: 'out',
    way: () => 'to your wallet',
  },
  earnings: {
    name: 'Earnings withdrawn',
    icon: WithdrawIcon,
    direction: 'out',
    way: paidTo,
  },
} as const

const kindOf = (move: MoneyMove) =>
  Object.hasOwn(KINDS, move.kind)
    ? KINDS[move.kind as keyof typeof KINDS]
    : null

/**
 * Whether the open list says that some money is not listed. The server
 * cannot tell for a moment after each settled tip, and can find money a
 * moment before its record: the line neither goes and comes back then, nor
 * appears in a list that opened without it. A list without it gets it when
 * it is opened again.
 */
function useUnlisted(moves: MoneyMoves | null | undefined): boolean {
  const [said, setSaid] = useState<boolean | null>(null)
  const now = moves?.unlisted ?? null
  let next = said
  if (!moves) next = null
  else if (now !== null && said !== false) next = now
  if (next !== said) setSaid(next)
  return next === true
}

/**
 * Money that came into the balance, and what went from it and from earnings
 * to the person's wallet or passkey account, below the tips and apart from
 * them. Each line is one transaction with its exact amount, its day and its
 * public record, so there is no second receipt to open. Dollars are stated
 * only where the money was given in dollars. Where money came into the
 * balance that no record lists, one line says so: under the rows, or alone,
 * under no title, when there are none.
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
  const source = usePocketSource()
  const passkey = (source.usePasskeyAccount ?? walletAccount)()
  const someUnlisted = useUnlisted(moves)
  const rows = (moves?.newest ?? []).flatMap((move) => {
    const kind = kindOf(move)
    return kind ? [{ move, kind }] : []
  })
  const unlisted = someUnlisted ? (
    <p className="qt-pocket__fine">
      Some money that came into your balance is not listed here.
    </p>
  ) : null
  if (rows.length === 0) return unlisted
  const Title = level === 3 ? 'h3' : 'h4'
  return (
    <section className="qt-pocket__list" aria-labelledby={ID}>
      <Title id={ID} className="qt-pocket__list-title">
        Money in and out
      </Title>
      <ul className="qt-pocket__rows" data-role="moves">
        {rows.map(({ move, kind }) => {
          const exact = formatExactAmount(move.baseUnits, move.token)
          // Only a writer with a wallet withdraws earnings themselves.
          const name =
            move.kind === 'earnings' && passkey !== false
              ? 'Earnings paid'
              : kind.name
          return (
            <li key={move.id}>
              <ActivityRow
                lead={
                  <span className="qt-pocket__glyph">
                    <Icon icon={kind.icon} size={20} />
                  </span>
                }
                name={name}
                amount={
                  move.cents === null
                    ? undefined
                    : {
                        cents: move.cents,
                        display: source.format.money(move.cents),
                      }
                }
                direction={kind.direction}
                status="done"
                detail={
                  'way' in kind && move.token
                    ? `${exact} ${kind.way(passkey)}`
                    : exact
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
                      of {name.toLowerCase()}, {exact}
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
      {unlisted}
    </section>
  )
}
