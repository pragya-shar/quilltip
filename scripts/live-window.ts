/**
 * Runs the operations of one approved maintenance window on the live Convex
 * deployment (docs/operations/payments-v2-cutover.md, "Live window approval").
 *
 *   bun scripts/live-window.ts check [<operation> <args>...]   # dry mode, no network
 *   bun scripts/live-window.ts run <operation> <args>...
 *
 * Run it with Bun directly, not through `bun run`: `bun run` puts the
 * checkout's node_modules/.bin first in PATH, so a `bun` there would run in
 * place of this tool.
 *
 * Operations: deploy-dry-run, deploy, export <file.zip>, import <file.zip>,
 * env-set <NAME> <value>, env-remove <NAME>, convex-run <function> [json],
 * pause, resume. The rules are in scripts/lib/live-window.ts.
 *
 * `check` evaluates the approval (and the operation, if given) from local
 * state only: the shell environment, the checkout, the clock and the files.
 * `run` evaluates again, prints a warning and writes the log line. It then
 * builds the run's code from the approved commit itself, not from this
 * checkout (scripts/lib/live-window-build.ts: export by object id, checked
 * against the commit's tree; frozen install without scripts; system Node and
 * a clean environment), checks the window again, and runs the Convex CLI
 * there with arguments it builds itself. `deploy` runs the dry run first and
 * pushes only if the dry run names the approved deployment and no other.
 * `pause` and `resume` are dashboard steps; the tool records them and runs
 * nothing.
 */
import path from 'path'
import { fileURLToPath } from 'url'
import { LIVE_CONVEX_DEPLOYMENTS } from '../convex/lib/networkGuard'

import {
  TAKE_OVER_LOCK_FLAG,
  acquireLiveLock,
  type LiveLock,
} from './lib/live-lock'
import { prepareWindowBuild, type WindowBuild } from './lib/live-window-build'
import {
  LIVE_WINDOW_APPROVAL_ENV,
  LIVE_WINDOW_ENV_REMOVE,
  LIVE_WINDOW_ENV_SET,
  LIVE_WINDOW_FORMAT,
  LIVE_WINDOW_FUNCTIONS,
  LIVE_WINDOW_OPERATIONS,
  appendLiveWindowLog,
  approvalTimeRefusals,
  convexUrlsInOutput,
  describeLiveWindowArgs,
  evaluateLiveWindow,
  liveWindowWarning,
  minutesLeft,
  parseLiveWindowApproval,
  readLiveWindowFacts,
  restoreArchiveDigest,
  stageRestoreCopy,
  type LiveWindowDecision,
  type LiveWindowFacts,
  type LiveWindowLogEntry,
} from './lib/live-window'
import { NetworkGuardError } from './lib/network-guard'
import {
  inspectRestoreFields,
  restoreFieldCounts,
  restoreScanError,
} from './lib/live-restore-fields'
import {
  captureConvex,
  captureOperatorChild,
  maskedField,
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
  type DeploymentVerification,
} from './lib/live-operator-output'
import {
  LIVE_PRIVATE_OUTPUT_ENV,
  privateDestination,
  privateFunctionDestination,
  runWithPrivateArchive,
  runWithPrivateResult,
  samePrivateDestination,
  reportPrivateArtifact,
  reportPrivateGitCheck,
  type PrivateArtifact,
} from './lib/live-private-output'

type EnvLike = Record<string, string | undefined>
type BuiltTree = { tree: string }

export type LiveWindowDeps = {
  facts: () => LiveWindowFacts
  /** A fresh clock sample immediately before an already checked import. */
  now?: () => Date
  /**
   * Build the run's code from the approved commit (export, check, install).
   * Throws NetworkGuardError when it cannot. Returns the checked tree id.
   */
  build: (decision: LiveWindowDecision) => BuiltTree | Promise<BuiltTree>
  /** Run the Convex CLI in the build, capturing both streams. */
  spawn: (
    convexArgs: string[],
    signal?: AbortSignal,
    beforeSpawn?: () => void
  ) => CapturedCommand | Promise<CapturedCommand>
  /** Remove the build. */
  close: () => void
  /** Append one log line; throws NetworkGuardError when it cannot. */
  log: (entry: LiveWindowLogEntry, now: Date) => void
  /** SHA-256 of a file. */
  sha256: (file: string) => string
  /** Private copy of a restore archive, imported in place of the original. */
  stage: (file: string) => { path: string; cleanup: () => void }
  scanRestore?: typeof inspectRestoreFields
  /**
   * The run lock for the deployment (scripts/lib/live-lock.ts), shared with
   * the read-only tool. Throws NetworkGuardError when another run holds it.
   */
  lock: (request: {
    operation: string
    deployment: string
    takeOver: boolean
  }) => LiveLock
}

function defaultDeps(env: EnvLike, signal?: AbortSignal): LiveWindowDeps {
  let build: WindowBuild | null = null
  return {
    facts: () => readLiveWindowFacts(env),
    now: () => new Date(),
    build: async (decision) => {
      build = await prepareWindowBuild({
        signal,
        commit: decision.approval.commit,
        repoRoot: readLiveWindowFacts(env).checkoutRoot,
        deployKey: env.CONVEX_DEPLOY_KEY?.trim() ?? '',
        bun: process.execPath,
        bunVersion: process.versions.bun,
        term: env.TERM,
        log: () => {},
      })
      return { tree: build.tree }
    },
    spawn: (convexArgs, signal, beforeSpawn) => {
      if (!build)
        return { status: null, stdout: '', stderr: '', captureFailed: true }
      const command = build.command(convexArgs)
      if (!beforeSpawn)
        return captureConvex(command, convexArgs[0] === 'export', signal)
      return operatorAsyncBoundary('LIVE_WINDOW_OPERATION', async () => {
        await checkOperatorInterrupt(signal)
        // Import checks its live clock after the final asynchronous boundary.
        beforeSpawn()
        return captureOperatorChild(command, { signal })
      })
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
    sha256: restoreArchiveDigest,
    stage: stageRestoreCopy,
    lock: (request) => acquireLiveLock({ tool: 'live-window', ...request }),
  }
}

const USAGE = `Usage:
  bun scripts/live-window.ts check [<operation> <args>...]
  bun scripts/live-window.ts run [--take-over-lock] <operation> <args>...

${LIVE_WINDOW_APPROVAL_ENV} format: ${LIVE_WINDOW_FORMAT}
Set ${LIVE_PRIVATE_OUTPUT_ENV} to a new private output file for continuations, reconciliation results, and indexer backfill.`

function approvalFields(env: EnvLike): Partial<LiveWindowLogEntry> {
  const parsed = parseLiveWindowApproval(env[LIVE_WINDOW_APPROVAL_ENV])
  if (
    'refusal' in parsed ||
    !LIVE_CONVEX_DEPLOYMENTS.includes(parsed.approval.deployment)
  )
    return {}
  return {
    deployment: parsed.approval.deployment,
    commit: parsed.approval.commit,
    windowEnd: parsed.approval.end.toISOString(),
  }
}

function decisionFields(decision: LiveWindowDecision) {
  return {
    operation: decision.request?.detail ?? 'check',
    deployment: decision.approval.deployment,
    commit: decision.approval.commit,
    windowEnd: decision.approval.end.toISOString(),
    ...(decision.request?.sha256 ? { sha256: decision.request.sha256 } : {}),
  }
}

function allowedSummary(): string {
  return [
    `Operations: ${LIVE_WINDOW_OPERATIONS.join(', ')}`,
    `  convex-run functions: ${LIVE_WINDOW_FUNCTIONS.join(', ')}`,
    `  env-set variables: ${Object.keys(LIVE_WINDOW_ENV_SET).join(', ')}`,
    `  env-remove variables: ${LIVE_WINDOW_ENV_REMOVE.join(', ')}`,
    '  pause, resume: Convex dashboard steps; recorded only.',
  ].join('\n')
}

/** Evaluate; on refusal print and log it. Returns null when refused. */
async function decide(
  args: string[] | null,
  env: EnvLike,
  deps: LiveWindowDeps,
  signal?: AbortSignal,
  stagedDigest?: string
): Promise<{
  decision: LiveWindowDecision
  facts: LiveWindowFacts
  destination: ReturnType<typeof privateFunctionDestination>
} | null> {
  await checkOperatorInterrupt(signal)
  const facts = deps.facts()
  await checkOperatorInterrupt(signal)
  try {
    const decision = evaluateLiveWindow(args, env, facts, {
      sha256: stagedDigest === undefined ? deps.sha256 : () => stagedDigest,
      // The private destination check gives leftover staging precedence over
      // an existing export name. Imports keep their existing file check.
      ...(args?.[0] === 'export' ? { exists: () => false } : {}),
    })
    await checkOperatorInterrupt(signal)
    const request = decision.request
    const destination =
      request?.operation === 'export' && args?.[1] !== undefined
        ? privateDestination(args[1], facts.checkoutRoot)
        : request?.operation === 'convex-run'
          ? privateFunctionDestination(
              request.convexArgs![1]!,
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
    try {
      deps.log(
        {
          event: 'refused',
          operation: describeLiveWindowArgs(args),
          ...approvalFields(env),
          ...refusal,
        },
        facts.now
      )
    } catch (logError) {
      if (logError instanceof NetworkGuardError) reportOperatorRefusal(logError)
      else throw logError
    }
    return null
  }
}

function log(
  deps: LiveWindowDeps,
  entry: LiveWindowLogEntry,
  now: Date
): boolean {
  try {
    deps.log(entry, now)
    return true
  } catch (error) {
    if (!(error instanceof NetworkGuardError)) throw error
    reportOperatorRefusal(error)
    return false
  }
}

export function runLiveWindowCli(
  argv: string[],
  env: EnvLike = process.env,
  deps?: LiveWindowDeps,
  signal?: AbortSignal
): Promise<number> {
  return operatorAsyncBoundary('LIVE_WINDOW_OPERATION', () =>
    executeWindow(argv, env, deps ?? defaultDeps(env, signal), signal)
  )
}

async function executeWindow(
  argv: string[],
  env: EnvLike,
  deps: LiveWindowDeps,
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
    ) {
      return 1
    }
    operatorTerminal.log(
      [
        `Window approval is valid for ${decision.approval.deployment} at ${decision.approval.commit}.`,
        `Window: ${decision.approval.start.toISOString()} to ${decision.approval.end.toISOString()} (${minutesLeft(decision.approval, facts.now)} min left).`,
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
  if (!result) return 1
  const destinationFields = reportPrivateGitCheck(result.destination)
  const { decision, facts } = result
  const request = decision.request
  if (!request) return 1

  if (!request.convexArgs) {
    if (
      !log(
        deps,
        { event: 'allowed', ...decisionFields(decision), ...destinationFields },
        facts.now
      )
    ) {
      return 1
    }
    operatorTerminal.warn(liveWindowWarning(decision, facts.now))
    operatorTerminal.log(
      `${request.operation} is a Convex dashboard step (Settings). Do it there now; this tool sends nothing.`
    )
    log(
      deps,
      { event: 'dashboard', ...decisionFields(decision) },
      deps.facts().now
    )
    return 0
  }

  // One live run at a time: taken before the build, released at the end.
  const lock = takeLock(deps, decision, args, takeOver)
  if (!lock) return 1
  try {
    await checkOperatorInterrupt(signal)
    if (
      !log(
        deps,
        { event: 'allowed', ...decisionFields(decision), ...destinationFields },
        facts.now
      )
    ) {
      return 1
    }
    operatorTerminal.warn(liveWindowWarning(decision, facts.now))
    return await runInBuild(
      args,
      env,
      decision,
      deps,
      result.destination,
      signal
    )
  } finally {
    try {
      deps.close()
    } finally {
      lock.release()
    }
  }
}

/** Takes the run lock, or prints and logs why not. Null when refused. */
function takeLock(
  deps: LiveWindowDeps,
  decision: LiveWindowDecision,
  args: string[],
  takeOver: boolean
): LiveLock | null {
  let lock: LiveLock
  try {
    lock = deps.lock({
      operation: describeLiveWindowArgs(args),
      deployment: decision.approval.deployment,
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
    return null
  }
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
      lock.release()
      return null
    }
  }
  return lock
}

/**
 * Build the run's code from the approved commit, check the window again (the
 * build takes time), and run the operation there.
 */
async function runInBuild(
  args: string[],
  env: EnvLike,
  decision: LiveWindowDecision,
  deps: LiveWindowDeps,
  originalDestination: ReturnType<typeof privateFunctionDestination>,
  signal?: AbortSignal
): Promise<number> {
  const request = decision.request
  if (!request?.convexArgs) return 1
  let tree: string
  try {
    await checkOperatorInterrupt(signal)
    tree = (await deps.build(decision)).tree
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
  const checked = await decide(args, env, deps, signal)
  if (!checked) return 1

  if (request.operation === 'deploy') {
    const dryRun = await deps.spawn(['deploy', '--dry-run'], signal)
    await checkOperatorInterrupt(signal)
    const targets = convexUrlsInOutput(`${dryRun.stdout}${dryRun.stderr}`)
    const deployment = decision.approval.deployment
    const summary = summarizeConvex(dryRun, undefined, true)
    const failed =
      dryRun.status !== 0 ||
      dryRun.captureFailed ||
      targets.length !== 1 ||
      targets[0] !== deployment
    const deploymentVerification = failed
      ? 'locally-approved'
      : 'dry-run-verified'
    reportConvex(
      'deploy-dry-run',
      deployment,
      summary,
      undefined,
      deploymentVerification
    )
    if (failed) {
      const refusal = reportOperatorRefusal(
        operatorError([
          operatorRefusal(
            'LIVE_WINDOW_OTHER_TARGET',
            'The dry run did not verify the approved target.',
            ...targets
              .filter((target) => target !== deployment)
              .map((target) => maskedField('deployment', target))
          ),
        ])
      )
      log(
        deps,
        {
          event: 'finished',
          ...decisionFields(decision),
          operation: 'deploy-dry-run',
          deploymentVerification,
          ...summary,
          ...refusal,
        },
        deps.facts().now
      )
      return 1
    }
    log(
      deps,
      {
        event: 'finished',
        ...decisionFields(decision),
        operation: 'deploy-dry-run',
        deploymentVerification,
        ...summary,
      },
      checked.facts.now
    )
    // Check the window again: the dry run takes time.
    const again = await decide(args, env, deps, signal)
    if (!again) return 1
  }

  if (request.operation === 'import') {
    return runImport(args, env, decision, deps, signal)
  }

  const convexArgs = request.convexArgs
  let run: Awaited<ReturnType<typeof runWithPrivateResult>>
  try {
    const destination = samePrivateDestination(
      originalDestination,
      checked.destination
    )
    if (request.operation === 'export' && destination) {
      run = await runWithPrivateArchive(
        destination,
        (staged) => deps.spawn([...convexArgs.slice(0, -1), staged], signal),
        { signal, reportReady: reportPrivateArtifact }
      )
    } else {
      run = await runWithPrivateResult(
        destination,
        () => deps.spawn(convexArgs, signal),
        { signal, reportReady: reportPrivateArtifact }
      )
    }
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
  return finishCommand(
    decision,
    deps,
    run.command,
    run.artifact,
    run.outputError
  )
}

function finishCommand(
  decision: LiveWindowDecision,
  deps: LiveWindowDeps,
  command: CapturedCommand,
  artifact?: PrivateArtifact,
  outputError?: NetworkGuardError
): number {
  const request = decision.request!
  const fn =
    request.operation === 'convex-run' ? request.convexArgs?.[1] : undefined
  const summary = summarizeConvex(
    command,
    fn,
    request.operation === 'deploy' || request.operation === 'deploy-dry-run'
  )
  const target = decision.approval.deployment
  const dryRunTargets =
    request.operation === 'deploy-dry-run'
      ? convexUrlsInOutput(`${command.stdout}${command.stderr}`)
      : []
  const deploymentVerification: DeploymentVerification =
    request.operation === 'deploy' ||
    (command.status === 0 &&
      !command.captureFailed &&
      dryRunTargets.length === 1 &&
      dryRunTargets[0] === target)
      ? 'dry-run-verified'
      : 'locally-approved'
  reportConvex(
    request.operation === 'env-set'
      ? request.detail
      : fn
        ? `convex-run ${fn}`
        : request.operation,
    target,
    summary,
    artifact,
    deploymentVerification
  )
  const refusal = outputError && reportOperatorRefusal(outputError)
  log(
    deps,
    {
      event: 'finished',
      ...decisionFields(decision),
      ...summary,
      deploymentVerification,
      ...(artifact ? { artifact } : {}),
      ...(artifact && request.operation === 'export'
        ? { sha256: artifact.sha256 }
        : {}),
      ...refusal,
    },
    deps.facts().now
  )
  return outputError || command.captureFailed ? 1 : (command.status ?? 1)
}

/**
 * Import a private copy of the approved restore archive, after checking that
 * the copy still has the approved SHA-256. The scan and import use the same
 * private copy for this run.
 */
async function runImport(
  args: string[],
  env: EnvLike,
  decision: LiveWindowDecision,
  deps: LiveWindowDeps,
  signal?: AbortSignal
): Promise<number> {
  const request = decision.request
  const expected = request?.sha256
  if (!request?.file || !expected) return 1
  let staged: { path: string; cleanup: () => void }
  try {
    staged = deps.stage(request.file)
  } catch {
    const refusal = reportOperatorRefusal(
      operatorError([
        operatorRefusal(
          'LIVE_WINDOW_RESTORE',
          'The restore archive cannot be copied.',
          maskedField('path', request.file)
        ),
      ])
    )
    log(
      deps,
      { event: 'refused', ...decisionFields(decision), ...refusal },
      deps.facts().now
    )
    return 1
  }
  try {
    await checkOperatorInterrupt(signal)
    const copied = deps.sha256(staged.path)
    await checkOperatorInterrupt(signal)
    if (copied !== expected) {
      const refusal = reportOperatorRefusal(
        operatorError([
          operatorRefusal(
            'LIVE_WINDOW_RESTORE',
            'The restore archive changed after the check.'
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
    await checkOperatorInterrupt(signal)
    let found: Awaited<ReturnType<typeof inspectRestoreFields>>
    try {
      found = await (deps.scanRestore ?? inspectRestoreFields)(
        staged.path,
        signal
      )
    } catch (error) {
      await checkOperatorInterrupt(signal)
      if (!(error instanceof NetworkGuardError)) throw error
      return refuseScannedImport(decision, deps, error)
    }
    await checkOperatorInterrupt(signal)
    const fields = restoreFieldCounts(found, request.restoreCounts ?? {})
    operatorTerminal.log(JSON.stringify({ restoreFields: fields }))
    if (
      !log(
        deps,
        {
          event: 'restore-scan',
          ...decisionFields(decision),
          restoreFields: fields,
        },
        deps.facts().now
      )
    )
      return 1
    if (fields.some(({ found, approved }) => found !== approved)) {
      return refuseScannedImport(
        decision,
        deps,
        restoreScanError(
          'The archive counts differ from the approved field counts.'
        )
      )
    }

    // The validated copy supplies the digest. Read the live approval and
    // checkout again so the scan cannot spend time beyond their window.
    const checked = await decide(args, env, deps, signal, copied)
    if (!checked) return 1
    const { approval, request: approvedRequest } = checked.decision
    const original = decision.approval
    if (
      approvedRequest?.operation !== 'import' ||
      approvedRequest.sha256 !== copied ||
      approval.deployment !== original.deployment ||
      approval.commit !== original.commit ||
      approval.start.getTime() !== original.start.getTime() ||
      approval.end.getTime() !== original.end.getTime() ||
      restoreFieldCounts(found, approvedRequest.restoreCounts ?? {}).some(
        ({ found, approved }) => found !== approved
      )
    ) {
      return refuseScannedImport(
        decision,
        deps,
        restoreScanError('The restore approval changed during the scan.')
      )
    }
    await checkOperatorInterrupt(signal)
    let run: CapturedCommand
    try {
      run = await deps.spawn(
        ['import', '--replace-all', '-y', staged.path],
        signal,
        () => {
          const refusals = approvalTimeRefusals(
            approval,
            deps.now?.() ?? deps.facts().now
          )
          if (refusals.length) throw operatorError(refusals)
        }
      )
    } catch (error) {
      await checkOperatorInterrupt(signal)
      if (!(error instanceof NetworkGuardError)) throw error
      return refuseScannedImport(decision, deps, error)
    }
    return finishCommand(decision, deps, run)
  } finally {
    staged.cleanup()
  }
}

function refuseScannedImport(
  decision: LiveWindowDecision,
  deps: LiveWindowDeps,
  error: NetworkGuardError
): number {
  const refusal = reportOperatorRefusal(error)
  log(
    deps,
    { event: 'refused', ...decisionFields(decision), ...refusal },
    deps.facts().now
  )
  return 1
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (scriptPath === fileURLToPath(import.meta.url)) {
  void runOperatorExecutable((signal) =>
    runLiveWindowCli(process.argv.slice(2), process.env, undefined, signal)
  ).then((code) => {
    process.exitCode = code
  })
}
