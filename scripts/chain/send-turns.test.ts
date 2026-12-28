/// <reference types="vite/client" />
/**
 * The line in front of a paying account (`convex/lib/sponsor/turns.ts`): the
 * real table, the real watch and the real scheduler, whose jobs are read here
 * and never run. The runs that a turn starts are tested where they send
 * (`first-deploy-orders.test.ts`).
 */
import { convexTest } from 'convex-test'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import {
  NOT_QUEUED_PAUSE_MS,
  RANK_RECOVERY,
  TURN_MS,
  askTurn,
  backupAsk,
  leaveTurn,
  rentAsk,
  takeFreeTurn,
  waitsForTurn,
  type TurnAsk,
} from '../../convex/lib/sponsor/turns'
import { loadAll, loadOnce } from './loadOnce'

const modules = loadOnce(import.meta.glob('../../convex/**/*.ts'))
beforeAll(() => loadAll(modules), 120_000)

const T0 = Date.UTC(2026, 11, 28, 12)
let warnings: unknown[][] = []
beforeEach(() => {
  // No timer runs: a scheduled job stays a record.
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(T0)
  warnings = []
  vi.spyOn(console, 'warn').mockImplementation(
    (...args) => void warnings.push(args)
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const at = (seconds: number) => vi.setSystemTime(T0 + seconds * 1000)
/** To a tenth: the test backend may move a write's clock on by 1 ms. */
const seconds = (time: number) => Math.round((time - T0) / 100) / 10

function newLine(account: TurnAsk['account'] = 'treasury') {
  const t = convexTest(schema, modules)
  const grants = new Map<string, Id<'practiceGrants'>>()
  const grantOf = async (name: string) => {
    const known = grants.get(name)
    if (known) return known
    const id = await t.run(async (ctx) => {
      const userId = await ctx.db.insert('users', {
        username: name,
        createdAt: 0,
        updatedAt: 0,
      } as never)
      return ctx.db.insert('practiceGrants', {
        userId,
        reader: name,
        kind: 'session',
        amount: '1',
        day: '2026-12-28',
        status: 'pending',
        createdAt: 0,
        updatedAt: 0,
      })
    })
    grants.set(name, id)
    return id
  }
  const nameOf = (id: unknown) =>
    [...grants].find(([, grantId]) => grantId === id)?.[0]
  const run = <R>(f: (ctx: MutationCtx) => Promise<R>) =>
    t.run((ctx) => f(ctx as unknown as MutationCtx))
  return {
    t,
    run,
    ask: async (name: string, rank?: number) => {
      const grantId = await grantOf(name)
      const { turn, waited } = await run((ctx) =>
        askTurn(ctx, {
          account,
          ref: name,
          run: { kind: 'gift', grantId },
          ...(rank === undefined ? {} : { rank }),
        })
      )
      return { turn, waited }
    },
    /** Its run claims it to sign. */
    claim: (name: string) =>
      run(async (ctx) =>
        ctx.db.patch(await grantOf(name), { signClaim: 'run' })
      ),
    leave: (name: string, pauseMs?: number) =>
      run((ctx) => leaveTurn(ctx, name, pauseMs)),
    rows: () => t.run((ctx) => ctx.db.query('sendTurns').collect()),
    /** The runs started, as `name@seconds`. */
    started: () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect())
          .filter((j) => j.name.startsWith('practice'))
          .map(
            (j) =>
              `${nameOf((j.args[0] as { grantId: string }).grantId)}@${seconds(j.scheduledTime)}`
          )
      ),
    watches: () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect())
          .filter((j) => j.name.startsWith('sendTurns'))
          .map((j) => ({
            at: seconds(j.scheduledTime),
            turn: (j.args[0] as { turn: Id<'sendTurns'> }).turn,
          }))
      ),
  }
}

describe('a lone send', () => {
  it('goes on at once, is watched by nothing, and leaves no row', async () => {
    const l = newLine()
    expect(await l.ask('a')).toEqual({ turn: true, waited: false })
    // Asked again by the same send: the same turn.
    at(3)
    expect(await l.ask('a')).toEqual({ turn: true, waited: false })
    expect(await l.rows()).toHaveLength(1)
    await l.leave('a')
    expect(await l.rows()).toEqual([])
    expect(await l.started()).toEqual([])
    expect(await l.watches()).toEqual([])
  })

  it('leaving a line it is not in changes nothing', async () => {
    const l = newLine()
    await l.ask('a')
    await l.leave('b')
    expect(await l.rows()).toHaveLength(1)
    expect(await l.started()).toEqual([])
  })

  it('after a turn that ran out unwatched, the next comer goes on at once', async () => {
    const l = newLine()
    await l.ask('a')
    at(TURN_MS / 1000)
    expect(await l.ask('b')).toEqual({ turn: true, waited: false })
    expect((await l.rows()).map((r) => r.ref)).toEqual(['b'])
    // What is left of the first one ends nothing of the second.
    await l.leave('a')
    expect((await l.rows()).map((r) => r.ref)).toEqual(['b'])
  })
})

describe('several sends', () => {
  it('go one after the other, in the order asked, each when the one before is over', async () => {
    const l = newLine()
    await l.ask('a')
    for (const [i, name] of ['b', 'c', 'd'].entries()) {
      at(i + 1)
      expect(await l.ask(name)).toEqual({ turn: false, waited: true })
    }
    // Asked again while it waits: one place, and the same one.
    at(4)
    expect(await l.ask('c')).toEqual({ turn: false, waited: true })
    expect(await l.rows()).toHaveLength(4)
    expect(await l.started()).toEqual([])
    for (const [i, name] of ['a', 'b', 'c', 'd'].entries()) {
      at(10 + i)
      if (name !== 'a')
        expect(await l.ask(name)).toEqual({ turn: true, waited: true })
      await l.leave(name)
    }
    expect(await l.started()).toEqual(['b@10', 'c@11', 'd@12'])
    expect(await l.rows()).toEqual([])
  })

  it('a person who gets back into their account goes before the ones that wait', async () => {
    const l = newLine()
    await l.ask('a')
    at(1)
    await l.ask('b')
    at(2)
    await l.ask('back', RANK_RECOVERY)
    at(3)
    await l.leave('a')
    await l.leave('back')
    await l.leave('b')
    expect(await l.started()).toEqual(['back@3', 'b@3'])
  })

  it('one that gives up its place holds up nobody and starts nobody', async () => {
    const l = newLine()
    await l.ask('a')
    await l.ask('b')
    at(1)
    await l.ask('c')
    await l.leave('b')
    expect(await l.started()).toEqual([])
    await l.leave('a')
    expect(await l.started()).toEqual(['c@1'])
  })

  it('the node did not queue it: the next one starts after a pause', async () => {
    const l = newLine()
    await l.ask('a')
    await l.ask('b')
    await l.leave('a', NOT_QUEUED_PAUSE_MS)
    expect(await l.started()).toEqual([`b@${NOT_QUEUED_PAUSE_MS / 1000}`])
  })

  it('each account has a line of its own', async () => {
    const l = newLine()
    await l.ask('a')
    const grantId = (await l.rows())[0]!.run
    const other = await l.run((ctx) =>
      askTurn(ctx, { account: 'sponsor', ref: 'z', run: grantId })
    )
    expect(other).toMatchObject({ turn: true, waited: false })
  })

  it('says who waits, not who sends', async () => {
    const l = newLine()
    await l.ask('a')
    await l.ask('b')
    const waits = (name: string) => l.run((ctx) => waitsForTurn(ctx, name))
    expect([await waits('a'), await waits('b'), await waits('c')]).toEqual([
      false,
      true,
      false,
    ])
  })
})

describe('a turn that nobody ends', () => {
  it('ends by itself after 20 s, and the next one starts then', async () => {
    const l = newLine()
    await l.ask('stuck')
    await l.claim('stuck')
    at(4)
    await l.ask('b')
    at(5)
    await l.ask('c')
    // One watch, however many wait, for the end of the turn that is held.
    const [watch, ...more] = await l.watches()
    expect(more).toEqual([])
    expect(watch!.at).toBe(20)
    at(20)
    await l.t.mutation(internal.sendTurns.watch, { turn: watch!.turn })
    expect(await l.started()).toEqual(['b@20'])
    expect((await l.rows()).map((r) => r.ref).sort()).toEqual(['b', 'c'])
    expect(warnings).toEqual([
      ['[sendTurns] SEND_TURN_OVER', { kind: 'gift', again: false }],
    ])
    // The one it started is watched too, while another waits behind it.
    expect((await l.watches()).map((w) => w.at)).toEqual([20, 40])
    // It lands late: its record ends nothing of the others.
    await l.leave('stuck')
    expect((await l.rows()).map((r) => r.ref).sort()).toEqual(['b', 'c'])
    expect(await l.started()).toEqual(['b@20'])
  })

  it('a watch that comes after its turn was left does nothing', async () => {
    const l = newLine()
    await l.ask('a')
    await l.ask('b')
    const [watch] = await l.watches()
    at(6)
    await l.leave('a')
    // The same send again, in a new place behind the one that waited.
    await l.ask('a')
    at(20)
    await l.t.mutation(internal.sendTurns.watch, { turn: watch!.turn })
    expect(await l.started()).toEqual(['b@6'])
    expect((await l.rows()).map((r) => r.ref).sort()).toEqual(['a', 'b'])
    expect(warnings).toEqual([])
  })

  it('its run was lost: one more turn behind the others, and only one', async () => {
    const l = newLine()
    await l.ask('a')
    await l.ask('lost')
    at(1)
    await l.ask('c')
    await l.leave('a')
    expect(await l.started()).toEqual(['lost@1'])
    const over = async (name: string, when: number) => {
      at(when)
      const turn = (await l.rows()).find((r) => r.ref === name)!._id
      expect(await l.watches()).toContainEqual({ at: when, turn })
      await l.t.mutation(internal.sendTurns.watch, { turn })
    }
    await over('lost', 21)
    expect(await l.started()).toEqual(['lost@1', 'c@21'])
    at(27)
    await l.leave('c')
    expect(await l.started()).toEqual(['lost@1', 'c@21', 'lost@27'])
    // Watched also with nobody behind it.
    await over('lost', 47)
    expect(await l.rows()).toEqual([])
    expect(await l.started()).toHaveLength(3)
  })

  /** A turn of a run that takes a stopped attempt over, whose run was lost. */
  const lostTakeover = async (now: object) => {
    const l = newLine('sponsor')
    const rowId = await l.run(async (ctx) => {
      const userId = await ctx.db.insert('users', {
        username: 'stopped',
        createdAt: 0,
        updatedAt: 0,
      } as never)
      return ctx.db.insert('passkeyCredentials', {
        userId,
        credentialId: 'cred',
        publicKey: 'pk',
        publicKeyRaw: 'pk',
        userHandle: 'h',
        rpId: 'localhost',
        counter: 0,
        backupEligible: true,
        backedUp: true,
        aaguid: '0',
        createdAt: 0,
        lastUsedAt: 0,
        account: {
          stage: 'deploying',
          attempts: 2,
          contractId: 'CSTOPPED',
          deployer: 'G',
          salt: 's',
          network: 'n',
          updatedAt: 0,
          ...now,
        },
      } as never)
    })
    const runs = () =>
      l.t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect())
          .filter((j) => j.name.startsWith('passkeyDeploy'))
          .map((j) => ({ at: seconds(j.scheduledTime), args: j.args[0] }))
      )
    const over = async (when: number) => {
      at(when)
      const turn = (await l.rows()).find((r) => r.ref === 'CSTOPPED')!._id
      await l.t.mutation(internal.sendTurns.watch, { turn })
    }
    await l.ask('a')
    await l.run((ctx) =>
      askTurn(ctx, {
        account: 'sponsor',
        ref: 'CSTOPPED',
        run: { kind: 'deploy', rowId, takeover: 2 },
      })
    )
    at(1)
    await l.leave('a')
    await over(21)
    const args = { rowId, takeover: 2, contractId: 'CSTOPPED' }
    return { l, runs, over, args }
  }

  it('a lost run that was to take a stopped attempt over gets one more turn too, and only one', async () => {
    const { l, runs, over, args } = await lostTakeover({})
    expect(await runs()).toEqual([
      { at: 1, args },
      { at: 21, args },
    ])
    await over(41)
    expect(await runs()).toHaveLength(2)
    expect(await l.rows()).toEqual([])
  })

  it.each([
    ['another attempt holds the account', { attempts: 3 }],
    ['the attempt waits for the deploy it sent', { waitingUntil: T0 }],
    ['the attempt was recorded as failed', { stage: 'failed', retrying: true }],
    ['the attempt was given back', { stage: 'pending', attempts: 0 }],
    ['the account is open', { stage: 'deployed' }],
    ['the account has another address', { contractId: 'COTHER' }],
  ])('%s: a run that takes over gets no other turn', async (_name, now) => {
    const { l, runs } = await lostTakeover(now)
    expect(await runs()).toHaveLength(1)
    expect(await l.rows()).toEqual([])
  })

  it('its watch is late: the next one that asks moves the line on, in its order', async () => {
    const l = newLine()
    await l.ask('stuck')
    at(1)
    await l.ask('b')
    at(21)
    expect(await l.ask('c')).toEqual({ turn: false, waited: true })
    expect(await l.started()).toEqual(['b@21'])
    // So does one that waits already.
    at(42)
    expect(await l.ask('c')).toEqual({ turn: false, waited: true })
    expect(await l.started()).toEqual(['b@21', 'c@42'])
    expect(await l.ask('c')).toEqual({ turn: true, waited: true })
  })

  it('asking again does not make a turn longer', async () => {
    const l = newLine()
    await l.ask('a')
    at(19)
    await l.ask('a')
    await l.ask('b')
    expect((await l.watches()).map((w) => w.at)).toEqual([20])
    at(20)
    // Over: it goes to the end like any other.
    expect(await l.ask('a')).toEqual({ turn: false, waited: true })
    expect(await l.started()).toEqual(['b@20'])
  })
})

describe('changes of an account’s passkeys, and its rent', () => {
  type OpKind = 'backup_add' | 'backup_remove' | 'backup_expire'
  type OpId = Id<'passkeyBackupOps'>

  /** The sponsor's line, with the changes of one open account. */
  const newChanges = async () => {
    const l = newLine('sponsor')
    const { userId, rowId, approverSessionId } = await l.run(async (ctx) => {
      const userId = await ctx.db.insert('users', {
        username: 'two passkeys',
        createdAt: 0,
        updatedAt: 0,
      } as never)
      const rowId = await ctx.db.insert('passkeyCredentials', {
        userId,
        credentialId: 'cred',
        publicKey: 'pk',
        publicKeyRaw: 'pk',
        userHandle: 'h',
        rpId: 'localhost',
        counter: 0,
        backupEligible: true,
        backedUp: true,
        aaguid: '0',
        createdAt: 0,
        lastUsedAt: 0,
        account: {
          stage: 'deployed',
          attempts: 1,
          contractId: 'COPEN',
          deployer: 'G',
          salt: 's',
          network: 'n',
          updatedAt: 0,
        },
      } as never)
      const approverSessionId = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: T0,
      })
      return { userId, rowId, approverSessionId }
    })
    /** A change that is approved and paid for, and not sent. */
    const change = (kind: OpKind) =>
      l.run((ctx) =>
        ctx.db.insert('passkeyBackupOps', {
          parentId: rowId,
          userId,
          account: 'COPEN',
          kind,
          pool: kind === 'backup_add' ? 'add' : 'recovery',
          day: '2026-12-28',
          open: true,
          approverCredentialId: 'cred',
          approverRuleId: 0,
          approverSessionId,
          preparedEntryB64: '',
          preparedNonce: '1',
          signatureExpirationLedger: 1,
          maxTime: 0,
          preparedLedger: 0,
          preparedNextId: 0,
          preparedCount: 0,
          maxFeeStroops: '1',
          feeState: 'reserved',
          status: 'queued',
          createdAt: 0,
          updatedAt: 0,
        })
      )
    const refOf = (opId: OpId) => `backup:${opId}`
    return {
      ...l,
      rowId,
      change,
      refOf,
      /** A run claims the change to send it. */
      claim: async (opId: OpId) => {
        const asked = await l.run(async (ctx) =>
          askTurn(ctx, backupAsk((await ctx.db.get(opId))!))
        )
        if (asked.turn)
          await l.run((ctx) => ctx.db.patch(opId, { status: 'submitted' }))
        return asked
      },
      giveBack: (opId: OpId, turn: number) =>
        l.t.mutation(internal.sendTurns.leave, { ref: refOf(opId), turn }),
      /** The end of the change itself. */
      over: (opId: OpId) => l.run((ctx) => leaveTurn(ctx, refOf(opId))),
      rent: () => l.run((ctx) => takeFreeTurn(ctx, rentAsk(rowId, userId))),
      rentPaid: () => l.leave(`rent:${userId}`),
      /** The runs that a turn started for a change. */
      runs: () =>
        l.t.run(async (ctx) =>
          (await ctx.db.system.query('_scheduled_functions').collect())
            .filter((j) => j.name.startsWith('passkeyBackup'))
            .map((j) => ({
              at: seconds(j.scheduledTime),
              ...(j.args[0] as { opId: OpId; turn: number }),
            }))
        ),
      endTurn: async (ref: string) => {
        const turn = (await l.rows()).find((r) => r.ref === ref)!._id
        await l.t.mutation(internal.sendTurns.watch, { turn })
      },
      refs: async () => (await l.rows()).map((r) => r.ref).sort(),
    }
  }

  it.each(['backup_remove', 'backup_expire'] as const)(
    '%s goes after the one send on its way, before ten first tips that wait',
    async (kind) => {
      const l = await newChanges()
      await l.ask('first')
      for (let i = 0; i < 10; i++) await l.ask(`tip ${i}`)
      at(1)
      const opId = await l.change(kind)
      expect(await l.claim(opId)).toEqual({ turn: false, waited: true })
      expect(await l.runs()).toEqual([])
      at(3)
      await l.leave('first')
      expect(await l.runs()).toMatchObject([{ at: 3, opId }])
      expect(await l.started()).toEqual([])
      expect(await l.claim(opId)).toMatchObject({ turn: true, waited: true })
      at(9)
      await l.over(opId)
      expect(await l.started()).toEqual(['tip 0@9'])
    }
  )

  it('a new passkey waits in the order asked, like a first tip', async () => {
    const l = await newChanges()
    await l.ask('first')
    at(1)
    await l.ask('before')
    at(2)
    const opId = await l.change('backup_add')
    await l.claim(opId)
    at(3)
    await l.ask('after')
    at(4)
    await l.leave('first')
    at(5)
    await l.leave('before')
    expect(await l.started()).toEqual(['before@4'])
    expect(await l.runs()).toMatchObject([{ at: 5, opId }])
    await l.over(opId)
    expect(await l.started()).toEqual(['before@4', 'after@5'])
  })

  it('its run ends without a send: the next one starts at once, and the change has no place left', async () => {
    const l = await newChanges()
    await l.ask('first')
    const opId = await l.change('backup_remove')
    await l.claim(opId)
    await l.ask('next')
    at(2)
    await l.leave('first')
    const [run] = await l.runs()
    at(4)
    await l.giveBack(opId, run!.turn)
    expect(await l.started()).toEqual(['next@4'])
    expect(await l.refs()).toEqual(['next'])
    // Given back twice, or by a later run of the same change: nothing.
    await l.giveBack(opId, run!.turn)
    expect(await l.refs()).toEqual(['next'])
    expect(warnings).toEqual([])
  })

  it('a turn is given back only by the run that has it, never while it waits', async () => {
    const l = await newChanges()
    await l.ask('first')
    at(1)
    const opId = await l.change('backup_remove')
    await l.claim(opId)
    const place = (await l.rows()).find((r) => r.ref === l.refOf(opId))!
    // It waits: no run has a turn to give back.
    await l.giveBack(opId, place.askedAt)
    expect(await l.refs()).toEqual([l.refOf(opId), 'first'].sort())
    at(2)
    await l.leave('first')
    const [run] = await l.runs()
    // Two runs of one change at once, and the other one claims.
    at(3)
    const other = await l.claim(opId)
    expect(other).toMatchObject({ turn: true, waited: true })
    await l.giveBack(opId, run!.turn)
    expect(await l.refs()).toEqual([l.refOf(opId)])
    // The one that claimed can end it.
    if (!other.turn) throw new Error('no turn')
    await l.giveBack(opId, other.held)
    expect(await l.refs()).toEqual([])
  })

  it('each claim in one turn has a name of its own, and the turn is no longer for it', async () => {
    const l = await newChanges()
    const opId = await l.change('backup_remove')
    const names: number[] = []
    // The same moment, and later: a resend asks again in the same turn.
    for (const when of [0, 0, 0, 19]) {
      at(when)
      const asked = await l.claim(opId)
      if (asked.turn) names.push(asked.held)
    }
    expect(new Set(names).size).toBe(4)
    await l.ask('next')
    expect((await l.watches()).map((w) => w.at)).toEqual([20])
  })

  it('its run was lost: one more turn while it is not sent, and only one', async () => {
    const l = await newChanges()
    await l.ask('first')
    const opId = await l.change('backup_remove')
    await l.claim(opId)
    at(1)
    await l.leave('first')
    at(21)
    await l.endTurn(l.refOf(opId))
    const [lost, again, ...more] = await l.runs()
    expect([lost!.at, again!.at, more]).toEqual([1, 21, []])
    // The lost one comes to life: it ends nothing of the second turn.
    await l.giveBack(opId, lost!.turn)
    expect(await l.refs()).toEqual([l.refOf(opId)])
    at(41)
    await l.endTurn(l.refOf(opId))
    expect(await l.refs()).toEqual([])
    expect(await l.runs()).toHaveLength(2)
    expect(warnings).toEqual([
      ['[sendTurns] SEND_TURN_OVER', { kind: 'backup', again: true }],
      ['[sendTurns] SEND_TURN_OVER', { kind: 'backup', again: false }],
    ])
  })

  it.each([
    ['was sent', { status: 'submitted' }],
    ['is over', { status: 'cancelled', open: undefined }],
  ] as const)(
    'a change that %s gets no other turn when its turn runs out',
    async (_name, now) => {
      const l = await newChanges()
      await l.ask('first')
      const opId = await l.change('backup_remove')
      await l.claim(opId)
      await l.ask('next')
      at(1)
      await l.leave('first')
      await l.run((ctx) => ctx.db.patch(opId, now))
      at(21)
      await l.endTurn(l.refOf(opId))
      expect(await l.refs()).toEqual(['next'])
      expect(await l.started()).toEqual(['next@21'])
      expect(await l.runs()).toHaveLength(1)
    }
  )

  it('rent takes a turn only when nobody has one and nobody waits, and never stands in the line', async () => {
    const l = await newChanges()
    await l.ask('first')
    expect(await l.rent()).toBe(false)
    await l.ask('next')
    expect(await l.rent()).toBe(false)
    expect(await l.refs()).toEqual(['first', 'next'])
    // Its turn ran out, and its watch is late: still not rent's.
    at(21)
    expect(await l.rent()).toBe(false)
    expect(await l.refs()).toEqual(['first', 'next'])
    await l.leave('first')
    await l.leave('next')
    expect(await l.rent()).toBe(true)
    // A second payment of the same account is a second turn.
    expect(await l.rent()).toBe(false)
    expect(await l.ask('tip')).toEqual({ turn: false, waited: true })
    at(24)
    await l.rentPaid()
    expect(await l.started()).toEqual(['next@21', 'tip@24'])
  })

  it('rent takes the place of a lone turn that ran out, and holds up nobody for longer than any other', async () => {
    const l = await newChanges()
    await l.ask('gone')
    at(21)
    expect(await l.rent()).toBe(true)
    const [ref, ...more] = await l.refs()
    expect([ref!.startsWith('rent:'), more]).toEqual([true, []])
    at(22)
    await l.ask('tip')
    expect((await l.watches()).map((w) => w.at)).toEqual([41])
    at(41)
    await l.endTurn(ref!)
    expect(await l.started()).toEqual(['tip@41'])
    expect(await l.refs()).toEqual(['tip'])
    expect(warnings).toEqual([
      ['[sendTurns] SEND_TURN_OVER', { kind: 'rent', again: false }],
    ])
  })

  it('the release before them can read each row, and its deploy leaves the open account alone', async () => {
    const l = await newChanges()
    const opId = await l.change('backup_remove')
    await l.claim(opId)
    const [change] = await l.rows()
    await l.over(opId)
    await l.rent()
    const [rent] = await l.rows()
    const known = ['account', 'ref', 'run', 'rank', 'askedAt', 'heldAt']
    for (const row of [change!, rent!]) {
      expect(row.run).toEqual({ kind: 'deploy', rowId: l.rowId })
      const { _id, _creationTime, ...fields } = row
      void [_id, _creationTime]
      expect(Object.keys(fields).sort()).toEqual([...known].sort())
    }
    const before = await l.t.run((ctx) => ctx.db.get(l.rowId))
    expect(
      await l.t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: l.rowId,
      })
    ).toBeNull()
    expect(await l.t.run((ctx) => ctx.db.get(l.rowId))).toEqual(before)
  })
})
