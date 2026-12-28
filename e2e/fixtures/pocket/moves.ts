import type { MoneyMove, MoneyMoves } from '@/lib/pocket/moves'

const DAY = 86_400_000
const hash = (n: number) => n.toString(16).padStart(64, '0')

/** Money in and out besides tips, as the server lists it (?moves=). */
export function moneyMoves(
  kind: string | null,
  now: number
): MoneyMoves | null {
  const practice = (n: number, at: number): MoneyMove => ({
    id: `practice-${n}`,
    kind: 'practice',
    baseUnits: '392700000',
    token: 'XLM',
    cents: 500,
    at,
    txHash: hash(n),
  })
  const earnings = (n: number, baseUnits: string, at: number | null) => ({
    id: `earnings-${n}`,
    kind: 'earnings',
    baseUnits,
    token: 'XLM' as const,
    cents: null,
    at,
    txHash: hash(n),
  })
  const own = (
    n: number,
    kind: 'added' | 'withdrawn',
    baseUnits: string,
    at: number
  ): MoneyMove => ({ ...earnings(n, baseUnits, at), id: `${kind}-${n}`, kind })
  switch (kind) {
    // A wallet's balance, filled and withdrawn to zero.
    case 'own':
      return {
        newest: [
          own(2, 'withdrawn', '999999993', now - 3_600_000),
          own(1, 'added', '1000000000', now - 4 * DAY),
        ],
        more: false,
      }
    // Money came in that no record lists: beside rows, and with none.
    case 'unlisted':
      return {
        newest: [own(1, 'added', '1000000000', now - 4 * DAY)],
        more: false,
        unlisted: true,
      }
    case 'only-unlisted':
      return { newest: [], more: false, unlisted: true }
    case 'few':
      return {
        newest: [
          earnings(3, '252992664', now - 2 * 3_600_000),
          practice(2, now - DAY),
          // Its event is not kept any more: no day is known.
          earnings(1, '1', null),
        ],
        more: false,
      }
    case 'many':
      return {
        newest: Array.from({ length: 20 }, (_, n) =>
          n % 4 === 1
            ? practice(n + 1, now - n * DAY)
            : n % 4 === 3
              ? own(
                  n + 1,
                  n % 8 === 3 ? 'added' : 'withdrawn',
                  '123456789012345678',
                  now - n * DAY
                )
              : earnings(n + 1, '123456789012345678', now - n * DAY)
        ),
        more: true,
      }
    case 'newer':
      return {
        newest: [
          { ...practice(4, now), kind: 'swapped' },
          { ...earnings(3, '5000000', now), token: 'EURC' as never },
          practice(2, now - DAY),
        ],
        more: false,
      }
    case 'none':
      return { newest: [], more: false }
    default:
      return null
  }
}

/** Where the earnings went, by each payment's own record (?went=): all to a
 * `wallet`, all to a `passkey` account, `both` (the newest to the passkey
 * account, the older ones to a wallet), or `unsaid`: an older server. */
export function movesWent(
  moves: MoneyMoves | null,
  went: string
): MoneyMoves | null {
  if (!moves || went === 'unsaid') return moves
  const newest = moves.newest.findIndex(({ kind }) => kind === 'earnings')
  const wentTo = (n: number) =>
    went === 'passkey' || (went === 'both' && n === newest)
      ? 'passkey'
      : 'wallet'
  return {
    ...moves,
    newest: moves.newest.map((move, n) =>
      move.kind === 'earnings' ? { ...move, to: wentTo(n) } : move
    ),
    earningsTo: went === 'both' || newest < 0 ? null : wentTo(newest),
  }
}
