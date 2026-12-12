/**
 * Runs a read-only operation on the live Convex deployment, outside a
 * maintenance window (docs/operations/chain-runbook.md, "Read-only operations
 * on the live deployment").
 *
 *   bun scripts/live-read.ts check [<function> [json]]   # dry mode, no network
 *   bun scripts/live-read.ts run <function> [json]
 *
 * Run it with Bun directly, not through `bun run`: `bun run` puts the
 * checkout's node_modules/.bin first in PATH.
 *
 * The functions and their argument shapes are in scripts/lib/live-read.ts.
 * `check` evaluates the approval (and the operation, if given) from local
 * state only. `run` evaluates again, prints a warning and writes the log
 * line, builds the Convex CLI from the checkout's HEAD commit
 * (scripts/lib/live-window-build.ts: export by object id, frozen install
 * without scripts, system Node, an environment with the deploy key only),
 * checks again, and runs `convex run <function> <json>` there, with the
 * arguments rebuilt from the checked values. It never pushes code.
 */
import path from 'path'
import { fileURLToPath } from 'url'

import {
  LIVE_READ_FUNCTIONS,
  LIVE_READ_FUNCTION_NAMES,
  describeLiveReadArgs,
  envFilesWithLiveAccess,
  evaluateLiveRead,
  liveReadBuildRoot,
  liveReadWarning,
  pruneOtherCaches,
  type LiveReadDecision,
  type LiveReadFacts,
} from './lib/live-read'
import {
  appendLiveWindowLog,
  readLiveWindowFacts,
  type LiveWindowLogEntry,
} from './lib/live-window'
import {
  TAKE_OVER_LOCK_FLAG,
  acquireLiveLock,
  type LiveLock,
} from './lib/live-lock'
import { prepareWindowBuild, type WindowBuild } from './lib/live-window-build'
import { NetworkGuardError } from './lib/network-guard'
import {
  captureConvex,
  checkOperatorInterrupt,
  operatorAsyncBoundary,
  operatorError,
  operatorRefusal,
  operatorTerminal,
  reportConvex,
  reportOperatorRefusal,
  runOperatorExecutable,
  summarizeConvex,
  type CapturedCommand,
} from './lib/live-operator-output'
import {
  LIVE_PRIVATE_OUTPUT_ENV,
  privateFunctionDestination,
  runWithPrivateResult,
  samePrivateDestination,
  reportPrivateArtifact,
  reportPrivateGitCheck,
} from './lib/live-private-output'

type EnvLike = Record<string, string | undefined>
type BuiltTree = { tree: string }

export type LiveReadDeps = {
  facts: () => LiveReadFacts
  /** Build the CLI from `commit`. Throws NetworkGuardError when it cannot. */
  build: (commit: string) => BuiltTree | Promise<BuiltTree>
  /** Run the Convex CLI in the build. */
  spawn: (
    convexArgs: string[],
    signal?: AbortSignal
  ) => CapturedCommand | Promise<CapturedCommand>
  /** Remove the build. */
  close: () => void
  /** Append one log line; throws NetworkGuardError when it cannot. */
  log: (entry: LiveWindowLogEntry, now: Date) => void
  /**
   * The run lock for the deployment (scripts/lib/live-lock.ts), shared with
   * the window tool. Throws NetworkGuardError when another run holds it.
   */
  lock: (request: {
    operation: string
    deployment: string
    takeOver: boolean
  }) => LiveLock
}

/** Read the local facts: the checkout, the clock and the `.env*` files. */
export function readLiveReadFacts(env: EnvLike): LiveReadFacts {
  const base = readLiveWindowFacts(env)
  return {
    now: base.now,
    head: base.head,
    dirty: base.dirty,
    ...(base.dirtyPaths ? { dirtyPaths: base.dirtyPaths } : {}),
    checkoutRoot: base.checkoutRoot,
    cwdRoot: base.cwdRoot,
    envFileHits: envFilesWithLiveAccess([base.checkoutRoot, process.cwd()]),
  }
}

function defaultDeps(env: EnvLike, signal?: AbortSignal): LiveReadDeps {
  let build: WindowBuild | null = null
  return {
    facts: () => readLiveReadFacts(env),
    build: async (commit) => {
      const root = liveReadBuildRoot()
      pruneOtherCaches(root, commit)
      build = await prepareWindowBuild({
        signal,
        commit,
        repoRoot: readLiveWindowFacts(env).checkoutRoot,
        deployKey: env.CONVEX_DEPLOY_KEY?.trim() ?? '',
        bun: process.execPath,
        bunVersion: process.versions.bun,
        term: env.TERM,
        root,
        log: () => {},
      })
      return { tree: build.tree }
    },
    spawn: (convexArgs, signal) => {
      if (!build)
        return { status: null, stdout: '', stderr: '', captureFailed: true }
      return captureConvex(build.command(convexArgs), false, signal)
    },
    close: () => {
      build?.cleanup()
      build = null
    },
    log: (entry, now) => {
      appendLiveWindowLog(
        entry,
        env,
        readLiveWindowFacts(env).checkoutRoot,
        now
      )
    },
    lock: (request) => acquireLiveLock({ tool: 'live-read', ...request }),
  }
}

const USAGE = `Usage:
  bun scripts/live-read.ts check [<function> [json]]
  bun scripts/live-read.ts run [--take-over-lock] <function> [json]
  Set ${LIVE_PRIVATE_OUTPUT_ENV} to a new private output file for continuations and account audits.`

function decisionFields(decision: LiveReadDecision) {
  return {
    operation: decision.request?.detail ?? 'read check',
    deployment: decision.deployment,
    commit: decision.commit,
  }
}

function allowedSummary(): string {
  return [
    'Read-only operations:',
    ...LIVE_READ_FUNCTION_NAMES.map((fn) => {
      const entry = LIVE_READ_FUNCTIONS[fn]
      const args = Object.keys(entry?.args ?? {})
      return `  ${fn} ${args.length ? `{${args.map((a) => `"${a}"`).join(', ')}}` : '(no arguments)'}`
    }),
  ].join('\n')
}

function log(deps: LiveReadDeps, entry: LiveWindowLogEntry, now: Date) {
  try {
    deps.log(entry, now)
    return true
  } catch (error) {
    if (!(error instanceof NetworkGuardError)) throw error
    reportOperatorRefusal(error)
    return false
  }
}

/** Evaluate; on refusal print and log it. Returns null when refused. */
async function decide(
  args: string[] | null,
  env: EnvLike,
  deps: LiveReadDeps,
  signal?: AbortSignal
): Promise<{
  decision: LiveReadDecision
  facts: LiveReadFacts
  destination: ReturnType<typeof privateFunctionDestination>
} | null> {
  await checkOperatorInterrupt(signal)
  const facts = deps.facts()
  await checkOperatorInterrupt(signal)
  try {
    const decision = evaluateLiveRead(args, env, facts)
    await checkOperatorInterrupt(signal)
    const destination =
      decision.request && !LIVE_READ_FUNCTIONS[decision.request.fn]?.countOnly
        ? privateFunctionDestination(
            decision.request.fn,
            env[LIVE_PRIVATE_OUTPUT_ENV],
            facts.checkoutRoot
          )
        : null
    await checkOperatorInterrupt(signal)
    return { decision, facts, destination }
  } catch (error) {
    await checkOperatorInterrupt(signal)
    if (!(error instanceof NetworkGuardError)) throw error
    const refusal = reportOperatorRefusal(error)
    log(
      deps,
      {
        event: 'refused',
        operation: describeLiveReadArgs(args),
        ...refusal,
      },
      facts.now
    )
    return null
  }
}

export function runLiveReadCli(
  argv: string[],
  env: EnvLike = process.env,
  deps?: LiveReadDeps,
  signal?: AbortSignal
): Promise<number> {
  return operatorAsyncBoundary('LIVE_READ_OPERATION', () =>
    executeRead(argv, env, deps ?? defaultDeps(env, signal), signal)
  )
}

async function executeRead(
  argv: string[],
  env: EnvLike,
  deps: LiveReadDeps,
  signal?: AbortSignal
): Promise<number> {
  const [command, ...rest] = argv
  // `run --take-over-lock …`: take over a lock held from another host.
  const takeOver = command === 'run' && rest[0] === TAKE_OVER_LOCK_FLAG
  const args = takeOver ? rest.slice(1) : rest
  if (command === 'check') {
    const result = await decide(
      args.length > 0 ? args : null,
      env,
      deps,
      signal
    )
    if (!result) return 1
    const destinationFields = reportPrivateGitCheck(result.destination)
    const { decision, facts } = result
    if (
      !log(
        deps,
        { event: 'check', ...decisionFields(decision), ...destinationFields },
        facts.now
      )
    )
      return 1
    operatorTerminal.log(
      [
        `Read-only approval is valid for ${decision.deployment}; runs are built from ${decision.commit}.`,
        decision.request
          ? `Operation allowed: ${decision.request.detail}`
          : allowedSummary(),
        'Dry mode: nothing was sent to any network.',
      ].join('\n')
    )
    return 0
  }

  if (command !== 'run' || args.length === 0) {
    operatorTerminal.error(USAGE)
    return 2
  }

  const result = await decide(args, env, deps, signal)
  if (!result?.decision.request) return 1
  const destinationFields = reportPrivateGitCheck(result.destination)
  const { decision, facts } = result
  const request = decision.request
  if (!request) return 1

  // One live run at a time: taken before the build, released at the end.
  let lock: LiveLock
  try {
    lock = deps.lock({
      operation: describeLiveReadArgs(args),
      deployment: decision.deployment,
      takeOver,
    })
  } catch (error) {
    if (!(error instanceof NetworkGuardError)) throw error
    const refusal = reportOperatorRefusal(error)
    log(
      deps,
      { event: 'refused', ...decisionFields(decision), ...refusal },
      deps.facts().now
    )
    return 1
  }

  try {
    await checkOperatorInterrupt(signal)
    if (lock.replaced) {
      const replaced = '<lock-holder>'
      operatorTerminal.warn('Took over the previous run lock.')
      if (
        !log(
          deps,
          { event: 'takeover', ...decisionFields(decision), replaced },
          deps.facts().now
        )
      ) {
        return 1
      }
    }
    if (
      !log(
        deps,
        { event: 'allowed', ...decisionFields(decision), ...destinationFields },
        facts.now
      )
    ) {
      return 1
    }
    operatorTerminal.warn(liveReadWarning(decision))
    let tree: string
    try {
      await checkOperatorInterrupt(signal)
      tree = (await deps.build(decision.commit)).tree
      await checkOperatorInterrupt(signal)
    } catch (error) {
      if (!(error instanceof NetworkGuardError)) throw error
      const refusal = reportOperatorRefusal(error)
      operatorTerminal.error('Nothing was run.')
      log(
        deps,
        {
          event: 'finished',
          ...decisionFields(decision),
          ...refusal,
          exitCode: 1,
        },
        deps.facts().now
      )
      return 1
    }
    if (
      !log(
        deps,
        { event: 'built', ...decisionFields(decision), tree },
        deps.facts().now
      )
    ) {
      return 1
    }
    // Check again after the build: the shell, the checkout or HEAD may have
    // changed meanwhile. The run uses the build of the first decision's
    // commit, so HEAD must still be that commit.
    const again = await decide(args, env, deps, signal)
    if (!again) return 1
    if (
      again.decision.commit !== decision.commit ||
      again.decision.request?.argsJson !== request.argsJson
    ) {
      const refusal = reportOperatorRefusal(
        operatorError([
          operatorRefusal(
            'LIVE_READ_CHECKOUT',
            'The checked release changed during the build.'
          ),
        ])
      )
      log(
        deps,
        {
          event: 'finished',
          ...decisionFields(decision),
          ...refusal,
          exitCode: 1,
        },
        deps.facts().now
      )
      return 1
    }
    let run: Awaited<ReturnType<typeof runWithPrivateResult>>
    try {
      run = await runWithPrivateResult(
        samePrivateDestination(result.destination, again.destination),
        () => deps.spawn(request.convexArgs, signal),
        { signal, reportReady: reportPrivateArtifact }
      )
    } catch (error) {
      if (!(error instanceof NetworkGuardError)) throw error
      const refusal = reportOperatorRefusal(error)
      log(
        deps,
        { event: 'refused', ...decisionFields(decision), ...refusal },
        deps.facts().now
      )
      return 1
    }
    const summary = summarizeConvex(run.command, request.fn)
    reportConvex(
      `read ${request.fn}`,
      decision.deployment,
      summary,
      run.artifact
    )
    const refusal = run.outputError && reportOperatorRefusal(run.outputError)
    log(
      deps,
      {
        event: 'finished',
        ...decisionFields(decision),
        ...summary,
        deploymentVerification: 'locally-approved',
        ...(run.artifact ? { artifact: run.artifact } : {}),
        ...refusal,
      },
      deps.facts().now
    )
    return run.outputError || run.command.captureFailed
      ? 1
      : (run.command.status ?? 1)
  } finally {
    try {
      deps.close()
    } finally {
      lock.release()
    }
  }
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (scriptPath === fileURLToPath(import.meta.url)) {
  void runOperatorExecutable((signal) =>
    runLiveReadCli(process.argv.slice(2), process.env, undefined, signal)
  ).then((code) => {
    process.exitCode = code
  })
}
