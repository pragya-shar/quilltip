/**
 * An accepted tip always settles in full, in any order, for every token and
 * both pots.
 *
 * A small model of the two sides: the balance contract (a balance and an
 * unspent gift per reader and token; a granted key's voucher is paid from
 * the gift, any other key's from the rest) and the server (which accepts a
 * tip only when `checkTipPot` says its pot covers it, and counts what each
 * pot already owes). The model is run from many seeds: tips in two tokens,
 * from granted and own keys, to several writers, settled in a random order
 * with new tips between settlements.
 */
import { describe, expect, it } from 'vitest'
import {
  checkTipPot,
  potOfKey,
  type PotKind,
  type Pots,
} from '../../convex/lib/chain/tipPlan'

const ZERO = BigInt(0)
const min = (...xs: bigint[]) => xs.reduce((a, b) => (a < b ? a : b))

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

type Pair = { token: string; pot: PotKind; writer: number }
const pairKey = (p: Pair) => `${p.token}|${p.pot}|${p.writer}`

/** The contract: per token a balance and an unspent gift; per pair what it paid. */
class Contract {
  balance = new Map<string, bigint>()
  gift = new Map<string, bigint>()
  paid = new Map<string, bigint>()

  /** Pays a voucher's cumulative amount; returns what it paid now. */
  settle(pair: Pair, cumulative: bigint): bigint {
    const key = pairKey(pair)
    const paid = this.paid.get(key) ?? ZERO
    const delta = cumulative - paid
    if (delta <= ZERO) return ZERO
    const balance = this.balance.get(pair.token) ?? ZERO
    const gift = this.gift.get(pair.token) ?? ZERO
    const gross =
      pair.pot === 'gift'
        ? min(delta, gift, balance)
        : min(delta, balance - gift)
    if (pair.pot === 'gift') this.gift.set(pair.token, gift - gross)
    this.balance.set(pair.token, balance - gross)
    this.paid.set(key, paid + gross)
    return gross
  }
}

/** The server: what each pair was promised, and what each pot still owes. */
class Server {
  cumulative = new Map<string, bigint>()
  pairs = new Map<string, Pair>()
  owed = new Map<string, bigint>()
  constructor(readonly contract: Contract) {}

  private owedKey = (token: string, pot: PotKind) => `${token}|${pot}`

  /** The account's pots in one token, each less what is reserved against it. */
  pots(token: string): Pots {
    const balance = this.contract.balance.get(token) ?? ZERO
    const stored = this.contract.gift.get(token) ?? ZERO
    const gift = stored < balance ? stored : balance
    return {
      gift: gift - (this.owed.get(this.owedKey(token, 'gift')) ?? ZERO),
      own: balance - gift - (this.owed.get(this.owedKey(token, 'own')) ?? ZERO),
    }
  }

  accept(pair: Pair, amount: bigint): boolean {
    const ok = checkTipPot({
      baseUnits: amount,
      pot: pair.pot,
      pots: this.pots(pair.token),
    }).ok
    if (!ok) return false
    const key = pairKey(pair)
    this.pairs.set(key, pair)
    this.cumulative.set(key, (this.cumulative.get(key) ?? ZERO) + amount)
    const owedKey = this.owedKey(pair.token, pair.pot)
    this.owed.set(owedKey, (this.owed.get(owedKey) ?? ZERO) + amount)
    return true
  }

  /** Settles one pair's voucher; returns what was promised and what was paid. */
  settle(key: string): { delta: bigint; gross: bigint } {
    const pair = this.pairs.get(key)!
    const cumulative = this.cumulative.get(key)!
    const delta = cumulative - (this.contract.paid.get(key) ?? ZERO)
    const gross = this.contract.settle(pair, cumulative)
    const owedKey = this.owedKey(pair.token, pair.pot)
    this.owed.set(owedKey, (this.owed.get(owedKey) ?? ZERO) - gross)
    return { delta, gross }
  }
}

const TOKENS = ['usdc', 'xlm']

function run(seed: number, tokens = TOKENS) {
  const random = mulberry32(seed)
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)]!
  const amount = (max: number) => BigInt(1 + Math.floor(random() * max))
  const contract = new Contract()
  for (const token of tokens) {
    const gift = random() < 0.7 ? amount(600) : ZERO
    contract.balance.set(token, gift + (random() < 0.8 ? amount(900) : ZERO))
    contract.gift.set(token, gift)
  }
  const server = new Server(contract)
  const log: string[] = []
  let accepted = 0
  let refused = 0
  for (let round = 0; round < 6; round++) {
    for (let i = 0; i < 12; i++) {
      const pair: Pair = {
        token: pick(tokens),
        pot: potOfKey({ granted: random() < 0.5 }),
        writer: Math.floor(random() * 3),
      }
      if (server.accept(pair, amount(250))) accepted++
      else refused++
    }
    // Settle some of the pairs, in a random order, with tips still to come.
    const keys = [...server.pairs.keys()].sort(() => random() - 0.5)
    for (const key of keys.slice(0, Math.ceil(keys.length * random()))) {
      const { delta, gross } = server.settle(key)
      expect(gross, `seed ${seed}: ${key} paid short`).toBe(delta)
      log.push(`${key}:${gross}`)
    }
  }
  for (const key of [...server.pairs.keys()].sort(() => random() - 0.5)) {
    const { delta, gross } = server.settle(key)
    expect(gross, `seed ${seed}: ${key} paid short at the end`).toBe(delta)
  }
  for (const [key, cumulative] of server.cumulative) {
    expect(contract.paid.get(key) ?? ZERO).toBe(cumulative)
  }
  for (const token of tokens) {
    expect(contract.balance.get(token)! >= ZERO).toBe(true)
    expect(contract.gift.get(token)! >= ZERO).toBe(true)
    expect(contract.gift.get(token)! <= contract.balance.get(token)!).toBe(true)
    const pots = server.pots(token)
    expect(pots.gift >= ZERO && pots.own >= ZERO).toBe(true)
  }
  return { accepted, refused, contract }
}

describe('every accepted tip settles in full', () => {
  it('for 400 seeds of tips in two tokens and two pots, settled in any order', () => {
    let accepted = 0
    let refused = 0
    for (let seed = 1; seed <= 400; seed++) {
      const r = run(seed)
      accepted += r.accepted
      refused += r.refused
    }
    // The runs exercise both outcomes, not one.
    expect(accepted).toBeGreaterThan(2_000)
    expect(refused).toBeGreaterThan(2_000)
  })

  it('and the gift is spent only by granted keys, own money only by the others', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const random = mulberry32(seed)
      const contract = new Contract()
      contract.balance.set('usdc', BigInt(1_000))
      contract.gift.set('usdc', BigInt(400))
      const server = new Server(contract)
      const granted: Pair = { token: 'usdc', pot: 'gift', writer: 0 }
      const own: Pair = { token: 'usdc', pot: 'own', writer: 1 }
      let gift = ZERO
      let mine = ZERO
      for (let i = 0; i < 40; i++) {
        const a = BigInt(1 + Math.floor(random() * 90))
        if (random() < 0.5) {
          if (server.accept(granted, a)) gift += a
        } else if (server.accept(own, a)) mine += a
      }
      expect(gift <= BigInt(400)).toBe(true)
      expect(mine <= BigInt(600)).toBe(true)
      for (const key of [...server.pairs.keys()].reverse()) server.settle(key)
      expect(contract.gift.get('usdc')).toBe(BigInt(400) - gift)
      expect(contract.balance.get('usdc')).toBe(BigInt(1_000) - gift - mine)
    }
  })
})

describe('tokens do not touch each other', () => {
  it('a token’s outcome is the same with or without the other token’s tips', () => {
    // The dollar token alone, from the same starting money and the same tips.
    for (let seed = 1; seed <= 30; seed++) {
      const random = mulberry32(seed * 7919)
      const start = { balance: BigInt(900), gift: BigInt(300) }
      const tips = Array.from({ length: 60 }, () => ({
        token: random() < 0.5 ? 'usdc' : 'xlm',
        pot: potOfKey({ granted: random() < 0.5 }),
        writer: Math.floor(random() * 3),
        amount: BigInt(1 + Math.floor(random() * 200)),
      }))
      const outcome = (included: string[]) => {
        const contract = new Contract()
        for (const token of included) {
          contract.balance.set(token, start.balance)
          contract.gift.set(token, start.gift)
        }
        const server = new Server(contract)
        const taken: boolean[] = []
        for (const tip of tips) {
          if (!included.includes(tip.token)) continue
          taken.push(server.accept(tip, tip.amount))
        }
        for (const key of server.pairs.keys()) server.settle(key)
        return {
          usdc: [contract.balance.get('usdc'), contract.gift.get('usdc')],
          taken: tips
            .filter((t) => included.includes(t.token))
            .map((t, i) => (t.token === 'usdc' ? taken[i] : null))
            .filter((x) => x !== null),
        }
      }
      expect(outcome(['usdc', 'xlm'])).toEqual(outcome(['usdc']))
    }
  })
})

describe('why one shared figure is not enough', () => {
  it('a balance check without pots pays an accepted tip short', () => {
    // Gift 10 and own money 5. An own key tips 6 and a granted key 9: the
    // balance (15) covers both, but own money is only 5.
    const contract = new Contract()
    contract.balance.set('usdc', BigInt(15))
    contract.gift.set('usdc', BigInt(10))
    const own: Pair = { token: 'usdc', pot: 'own', writer: 0 }
    const granted: Pair = { token: 'usdc', pot: 'gift', writer: 1 }
    // Without pots both would be accepted (6 + 9 = 15), and the own tip
    // would be paid 5 of 6.
    expect(contract.settle(own, BigInt(6))).toBe(BigInt(5))
    // With pots the 6 is refused at acceptance, and the 9 is accepted.
    const fresh = new Contract()
    fresh.balance.set('usdc', BigInt(15))
    fresh.gift.set('usdc', BigInt(10))
    const server = new Server(fresh)
    expect(server.accept(own, BigInt(6))).toBe(false)
    expect(server.accept(own, BigInt(5))).toBe(true)
    expect(server.accept(granted, BigInt(9))).toBe(true)
    for (const key of server.pairs.keys()) {
      const { delta, gross } = server.settle(key)
      expect(gross).toBe(delta)
    }
  })
})
