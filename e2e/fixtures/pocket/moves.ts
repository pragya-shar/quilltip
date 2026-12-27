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
  switch (kind) {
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
          n % 2
            ? practice(n + 1, now - n * DAY)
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
