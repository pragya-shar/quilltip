/// <reference types="vite/client" />
// One hour of the timed jobs on a backend where nobody does anything: every
// job of convex/crons.ts runs as often as its schedule says, and every
// function call and database byte is counted. The free hosting plan bounds
// both, so what a quiet backend costs is a figure to keep.
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import { vi } from 'vitest'
import crons from '../../convex/crons'
import schema from '../../convex/schema'

type Registered = {
  isQuery?: boolean
  isMutation?: boolean
  isAction?: boolean
  _handler?: (...args: unknown[]) => unknown
}

/** Every function that ran, by its path, since the last `take`. */
const ran: string[] = []

/** The function, noting each run. */
function noted(path: string, fn: Registered): Registered {
  const { _handler: handler } = fn
  if (!handler || !(fn.isQuery || fn.isMutation || fn.isAction)) return fn
  return Object.assign(() => undefined, fn, {
    _handler: (...args: unknown[]) => {
      ran.push(path)
      return handler(...args)
    },
  })
}

const modules = Object.fromEntries(
  Object.entries(import.meta.glob('../../convex/**/*.ts')).map(
    ([file, load]) => [
      file,
      async () => {
        const path = file.replace('../../convex/', '').replace(/\.ts$/, '')
        const functions = (await load()) as Record<string, Registered>
        return Object.fromEntries(
          Object.entries(functions).map(([name, value]) => [
            name,
            typeof value === 'function'
              ? noted(`${path}:${name}`, value)
              : value,
          ])
        )
      },
    ]
  )
)

export const idleWorld = () => convexTest(schema, modules)
export type IdleWorld = ReturnType<typeof idleWorld>

/** Function calls, and the characters read from and written to the tables. */
export type Cost = {
  calls: number
  read: number
  written: number
  by: Record<string, number>
}
const none = (): Cost => ({ calls: 0, read: 0, written: 0, by: {} })
export type HourCost = {
  total: Cost
  /** By timed job, with the calls and the scheduled runs it caused. */
  jobs: Record<string, Cost>
}

type Job = {
  name: string
  args: [Record<string, unknown>?]
  schedule: { type: string; seconds?: number; minutes?: number; hours?: number }
}

const READS = new Set(['1.0/get', '1.0/queryStreamNext', '1.0/queryPage'])
const WRITES = new Set([
  '1.0/insert',
  '1.0/shallowMerge',
  '1.0/replace',
  '1.0/remove',
])

type Syscalls = {
  syscall: unknown
  asyncSyscall: (op: string, args: string) => Promise<string>
  jsSyscall: unknown
}

/** Adds to `cost` what `run` and the runs it schedules cost. */
async function counted(cost: Cost, run: () => Promise<unknown>): Promise<void> {
  const host = globalThis as unknown as { Convex: Syscalls }
  const real = host.Convex
  ran.length = 0
  host.Convex = {
    get syscall() {
      return real.syscall
    },
    get jsSyscall() {
      return real.jsSyscall
    },
    get asyncSyscall() {
      const call = real.asyncSyscall
      return async (op: string, args: string) => {
        if (WRITES.has(op)) cost.written += args.length
        const answer = await call(op, args)
        if (READS.has(op)) cost.read += answer.length
        return answer
      }
    },
  }
  try {
    await run()
  } finally {
    host.Convex = real
    cost.calls += ran.length
    for (const name of ran) cost.by[name] = (cost.by[name] ?? 0) + 1
  }
}

/** What `run` and the runs it schedules cost. */
export async function costOf(run: () => Promise<unknown>): Promise<Cost> {
  const cost = none()
  await counted(cost, run)
  return cost
}

const minutesOf = ({ schedule: s }: Job): number =>
  s.type === 'interval'
    ? (s.hours ?? 0) * 60 + (s.minutes ?? 0) + (s.seconds ?? 0) / 60
    : 24 * 60

async function runJob(t: IdleWorld, job: Job): Promise<void> {
  const [path, name] = job.name.split(':') as [string, string]
  const functions = (await modules[`../../convex/${path}.ts`]!()) as Record<
    string,
    { isAction?: boolean }
  >
  const args = job.args[0] ?? {}
  if (functions[name]!.isAction) {
    await t.action(makeFunctionReference<'action'>(job.name), args)
  } else {
    await t.mutation(makeFunctionReference<'mutation'>(job.name), args)
  }
}

/**
 * Runs `minutes` quiet minutes. Each job starts at minute 0, as on a deploy,
 * and then as its schedule says. Needs fake timers.
 */
export async function quietMinutes(
  t: IdleWorld,
  minutes = 60
): Promise<HourCost> {
  const jobs = (crons as unknown as { crons: Record<string, Job> }).crons
  const total = none()
  const byJob: HourCost['jobs'] = {}
  for (let minute = 0; minute < minutes; minute++) {
    for (const [title, job] of Object.entries(jobs)) {
      if (minute % minutesOf(job) !== 0) continue
      const cost = (byJob[title] ??= none())
      await counted(cost, async () => {
        await runJob(t, job)
        await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0))
      })
    }
    await vi.advanceTimersByTimeAsync(60_000)
  }
  for (const cost of Object.values(byJob)) {
    total.calls += cost.calls
    total.read += cost.read
    total.written += cost.written
    for (const [name, n] of Object.entries(cost.by)) {
      total.by[name] = (total.by[name] ?? 0) + n
    }
  }
  return { total, jobs: byJob }
}
