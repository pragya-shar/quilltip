import { describe, expect, test } from 'vitest'
import { stoppedWords } from '../../components/pocket/stoppedWords'
import {
  FLOW_START,
  flowNext,
  type Flow,
  type FlowEvent,
  type Goal,
  type Look,
  type PressEnd,
  type PromptStep,
  type Ready,
} from '../../components/you/passkeys/flow'
import {
  passkeysSentence,
  rowLine,
} from '../../components/you/passkeys/rowWords'
import { screenOf } from '../../components/you/passkeys/screens'
import {
  ANSWERS,
  ONLY_YOURS,
  UNFINISHED,
} from '../../components/you/passkeys/words'
import {
  groupBackupCode,
  KNOWN_BACKUP_CODES,
  type BackupAnswer,
  type BackupUnfinishedVariant,
  type MyPasskeys,
  type PasskeyBackupSummary,
} from '../../lib/passkey/backupAnswers'
import { passkeySummary } from '../../lib/profile/passkeySummary'

type OwnPasskey = MyPasskeys['passkeys'][number]

const HERE: OwnPasskey = { id: 'a', here: true, tested: true, addedAt: 0 }
const OTHER: OwnPasskey = { id: 'b', here: false, tested: true, addedAt: 1 }
const one: MyPasskeys = { addEnabled: true, passkeys: [HERE], now: null }
const two: MyPasskeys = { ...one, passkeys: [HERE, OTHER] }
const step = (doneCount: number, totalToday: number): BackupAnswer => ({
  kind: 'next_step',
  doneCount,
  totalToday,
  remainingTomorrow: 0,
  nextUsesEndDate: false,
})

/** A sheet as the component drives it: the server's word is read before each
 * drawing. */
function sheet(start: MyPasskeys) {
  let mine = start
  let flow: Flow = FLOW_START
  const send = (event: FlowEvent) => {
    flow = flowNext(flow, event)
    flow = flowNext(flow, { type: 'read', passkeys: mine })
  }
  send({ type: 'read', passkeys: mine })
  return {
    server(next: Partial<MyPasskeys>) {
      mine = { ...mine, ...next }
      send({ type: 'read', passkeys: mine })
    },
    go: (to: Goal) => send({ type: 'go', to, passkeys: mine }),
    look: (at: Look) => send({ type: 'look', at }),
    looked: (answer: BackupAnswer | 'none' | null) =>
      send({ type: 'looked', answer }),
    ready: (name: PromptStep, result: Ready = { until: 1 }) =>
      send({ type: 'ready', step: name, result }),
    lapsed: () => send({ type: 'lapsed' }),
    press: (name: PromptStep) => send({ type: 'press', step: name }),
    end: (name: PromptStep, result: PressEnd) =>
      send({ type: 'end', step: name, result }),
    get screen() {
      return screenOf(mine, flow)
    },
    get text() {
      const s = screenOf(mine, flow)
      return [s.heading, ...s.lines, s.note].filter(Boolean).join(' ')
    },
  }
}
const answered = (answer: BackupAnswer | null): PressEnd => ({
  end: 'answered',
  answer,
})

const VARIANTS: BackupUnfinishedVariant[] = [
  'only_stay_key',
  'other_rule_active',
  'chain_unreadable',
]
type Unfinished = Extract<BackupAnswer, { kind: 'unfinished_removal' }>
/** The live read's word for a closed account that waits for a press. */
const closed = (cause: Unfinished['cause'] = 'removal'): BackupAnswer => ({
  kind: 'unfinished_removal',
  variant: 'chain_unreadable',
  costReason: false,
  cause,
  mode: 'act',
})
/** The same account once it was read. */
function stands(answer: Unfinished) {
  const s = sheet({
    ...one,
    now: answer.mode === 'wait' ? answer : closed(answer.cause),
  })
  if (answer.mode === 'wait') return s
  s.look(answer.cause === 'removal' ? 'open' : 'account')
  s.looked(answer)
  return s
}
const UNFINISHED_ALL: Unfinished[] = VARIANTS.flatMap((variant) =>
  (['removal', 'outside'] as const).flatMap((cause) =>
    (['act', 'wait'] as const).flatMap((mode) =>
      [false, true].map((costReason) => ({
        kind: 'unfinished_removal' as const,
        variant,
        cause,
        mode,
        costReason,
      }))
    )
  )
)
const ALL: BackupAnswer[] = [
  { kind: 'waiting' },
  { kind: 'needs_test' },
  { kind: 'done', action: 'add', onlyStayKeyVerified: false },
  { kind: 'done', action: 'remove', onlyStayKeyVerified: false },
  { kind: 'done', action: 'remove', onlyStayKeyVerified: true },
  step(0, 1),
  step(0, 3),
  step(1, 3),
  { kind: 'retry_now', lostStillWorks: false },
  { kind: 'retry_now', lostStillWorks: true },
  { kind: 'retry_now', lostStillWorks: false, duplicate: true },
  { kind: 'retry_later', context: 'lost', lostStillWorks: false },
  { kind: 'retry_later', context: 'lost', lostStillWorks: true },
  { kind: 'retry_tomorrow', context: 'lost', lostStillWorks: true },
  { kind: 'sign_in_again', why: 'fresh_required' },
  { kind: 'sign_in_again', why: 'session_ended' },
  { kind: 'already_two' },
  { kind: 'busy' },
  { kind: 'cannot_here', reason: 'too_many_rules' },
  { kind: 'cannot_here', reason: 'archived_or_incomplete' },
  { kind: 'cannot_here', reason: 'account_changed' },
  { kind: 'cannot_here', reason: 'last_passkey' },
  ...UNFINISHED_ALL,
]

/** The answer to a press that removes the other passkey. */
function afterRemoving(answer: BackupAnswer | null) {
  const s = sheet(two)
  s.look({ lost: 'b' })
  s.looked(step(0, 1))
  s.press('remove')
  s.end('remove', answered(answer))
  return s
}

describe('the sentences', () => {
  test('there are at most twelve for all answers', () => {
    expect(Object.keys(ANSWERS).length).toBeLessThanOrEqual(12)
  })

  test.each(ALL.map((a) => [JSON.stringify(a), a] as const))(
    '%s says something, and promises nothing',
    (_, answer) => {
      for (const s of [
        afterRemoving(answer),
        (() => {
          const added = sheet(one)
          added.go('create')
          added.press('create')
          added.end('create', answered(answer))
          return added
        })(),
      ]) {
        expect(s.screen.lines.join(' ')).not.toBe('')
        expect(s.text).not.toMatch(
          /safe|ready to tip|only key|sponsor|rule|failed|withdraw|undefined/i
        )
      }
    }
  )

  test('only an answer that proved it says that only this passkey can act', () => {
    const says = ALL.filter((a) => afterRemoving(a).text.includes(ONLY_YOURS))
    expect(says).toEqual([
      { kind: 'done', action: 'remove', onlyStayKeyVerified: true },
      ...UNFINISHED_ALL.filter((a) => a.variant === 'only_stay_key'),
    ])
  })

  test('where money is first named, so is Stellar testnet', () => {
    const first = (text: string) =>
      text
        .split(/(?<=[.])\s/)
        .find((sentence) => /money|balance|cost|fee|fund/i.test(sentence))
    const added = sheet(one)
    added.go('create')
    const screens = [
      sheet(one),
      sheet({ ...one, addEnabled: false }),
      sheet(two),
      added,
      ...ALL.map(afterRemoving),
      ...UNFINISHED_ALL.map(stands),
    ].map((s) => s.screen.lines.join(' '))
    const sentences = [
      ...screens,
      ...(['two', 'closed_removal', 'closed_outside'] as const).map(
        (state) =>
          passkeysSentence({ addEnabled: true, state, closedMode: 'act' })!
      ),
    ]
      .map(first)
      .filter((sentence) => sentence !== undefined)
    expect(sentences.length).toBeGreaterThan(20)
    for (const sentence of sentences)
      expect(sentence).toContain('Stellar testnet')
    // It stands alone where the answer gives cost as the reason.
    expect(UNFINISHED.cost).toContain('Stellar testnet')
  })

  test('an answer this page does not know says that, not that nothing changed', () => {
    const s = afterRemoving(null)
    expect(s.text).toContain(ANSWERS.unclear)
    expect(s.text).not.toMatch(/nothing changed/i)
    expect(s.screen.main?.does).toEqual({ look: { lost: 'b' } })
  })

  test('no answer at all says the same', () => {
    const s = sheet(two)
    s.look({ lost: 'b' })
    s.looked(step(0, 1))
    s.press('remove')
    s.end('remove', { end: 'silent' })
    expect(s.text).toContain(ANSWERS.unclear)
  })

  test('a person who lost a device hears that its passkey still works', () => {
    expect(
      afterRemoving({ kind: 'retry_now', lostStillWorks: true }).text
    ).toBe(
      'Nothing changed This did not go through, and nothing changed. The lost passkey still works.'
    )
    expect(
      afterRemoving({
        kind: 'retry_tomorrow',
        context: 'lost',
        lostStillWorks: true,
      }).text
    ).toBe(
      'Not possible right now Quilltip cannot do this right now, and nothing changed. The lost passkey still works. Try again tomorrow.'
    )
  })

  test('nothing says a lost passkey still works unless the answer does', () => {
    // It can be gone already: the account is read again, not "try again".
    expect(
      afterRemoving({ kind: 'retry_now', lostStillWorks: false }).text
    ).not.toMatch(/still works/)
    const gone = afterRemoving({
      kind: 'retry_now',
      lostStillWorks: false,
      needsReconcile: true,
    })
    expect(gone.text).not.toMatch(/still works|nothing changed/i)
    expect(gone.screen.main?.does).toEqual({ look: { lost: 'b' } })
  })

  test('a change made outside Quilltip is not said to be the person’s own', () => {
    for (const a of UNFINISHED_ALL.filter((x) => x.cause === 'outside')) {
      const s = stands(a)
      expect(s.text).not.toMatch(/asked to remove|the removal/i)
      expect(s.screen.main?.label ?? '').not.toMatch(/removal/i)
    }
  })
})

test('every code of the server ends in a screen of this sheet', () => {
  for (const code of KNOWN_BACKUP_CODES)
    for (const accountClosed of [false, true]) {
      const answer = groupBackupCode(code, {
        context: 'lost',
        accountClosed,
        nextStep: { doneCount: 1, totalToday: 2 },
      })
      expect(answer, code).not.toBeNull()
      const { heading, lines } = afterRemoving(answer).screen
      expect(heading, code).not.toBeNull()
      expect(lines.join(' '), code).not.toBe('')
    }
})

describe('an unfinished removal', () => {
  test('has a press only where the person has something to do', () => {
    for (const a of UNFINISHED_ALL) {
      const { main, back } = stands(a).screen
      expect(main !== null).toBe(a.mode === 'act')
      expect(back).toBeNull()
    }
  })

  test('says what it is, in the exact words', () => {
    const line = (over: Partial<(typeof UNFINISHED_ALL)[number]>) =>
      stands({ ...UNFINISHED_ALL[0]!, ...over }).screen.lines
    expect(line({ variant: 'only_stay_key' })).toEqual([
      'The removal is not finished. Only your passkey can move money from this account on Stellar testnet now. Quilltip sends nothing from it until the removal is finished.',
    ])
    expect(line({ variant: 'other_rule_active' })).toEqual([
      'The removal is not finished. A passkey you asked to remove can still move money from this account on Stellar testnet, outside Quilltip.',
    ])
    expect(line({ variant: 'other_rule_active', costReason: true })).toEqual([
      'The removal is not finished. A passkey you asked to remove can still move money from this account on Stellar testnet, outside Quilltip. The next step costs more on Stellar testnet today than Quilltip pays. Try again later.',
    ])
    expect(line({ variant: 'chain_unreadable' })).toEqual([
      'The removal is not finished. We could not check this account. A passkey you asked to remove may still work.',
    ])
    const outside = (over: Partial<Unfinished>) =>
      line({ cause: 'outside', ...over })
    expect(outside({ variant: 'only_stay_key' })).toEqual([
      'Only your passkey can move money from this account on Stellar testnet now. Quilltip sends nothing from it until this is checked.',
    ])
    expect(outside({ variant: 'other_rule_active' })).toEqual([
      'The passkeys of this account changed outside Quilltip. Another one may be able to move money from it on Stellar testnet.',
    ])
    expect(outside({ variant: 'chain_unreadable', mode: 'wait' })).toEqual([
      'We could not check this account. Another passkey may still work. Quilltip finishes this by itself.',
    ])
  })
})

describe('adding a backup', () => {
  test('is three presses, one for each prompt, and ends with a test', () => {
    const s = sheet(one)
    expect(s.screen.main?.label).toBe('Add a backup passkey')
    s.go('create')
    s.press('create')
    s.end('create', { end: 'next' })
    expect(s.screen.key).toBe('check')
    s.press('check')
    s.end('check', { end: 'next' })
    expect(s.screen.key).toBe('approve')
    s.press('approve')
    s.end('approve', answered({ kind: 'waiting' }))
    s.server({ now: { kind: 'waiting' } })
    expect(s.screen).toMatchObject({ key: 'waiting', main: null, waits: true })
    s.server({ now: null, passkeys: [HERE, { ...OTHER, tested: false }] })
    expect(s.screen.heading).toBe('Backup passkey added')
    expect(s.screen.main?.does).toEqual({ press: 'test' })
    s.press('test')
    s.server({ passkeys: [HERE, OTHER] })
    s.end(
      'test',
      answered({ kind: 'done', action: 'add', onlyStayKeyVerified: false })
    )
    expect(s.screen).toMatchObject({
      note: 'Your backup passkey opens this account.',
      main: null,
    })
  })

  test('a test that passed is not asked for again while the list is behind', () => {
    const s = sheet({ ...one, passkeys: [HERE, { ...OTHER, tested: false }] })
    expect(s.screen.main?.does).toEqual({ go: 'test' })
    expect(s.screen.rows[1]?.line).toContain('Not tested yet')
    s.go('test')
    expect(s.screen.main?.does).toEqual({ press: 'test' })
    const before = s.screen.key
    s.press('test')
    s.end(
      'test',
      answered({ kind: 'done', action: 'add', onlyStayKeyVerified: false })
    )
    const works = s.screen
    expect(works.main).toBeNull()
    expect(works.rows[1]?.line).not.toContain('Not tested yet')
    // Another screen: the focus was on the button that is gone.
    expect(works.key).not.toBe(before)
    s.server({ passkeys: [HERE, OTHER] })
    expect(s.screen).toEqual(works)
  })

  test('a backup that is not in the list yet is not said to open the balance', () => {
    const s = sheet(one)
    s.go('create')
    s.press('approve')
    s.end(
      'approve',
      answered({ kind: 'done', action: 'add', onlyStayKeyVerified: false })
    )
    expect(s.text).not.toMatch(/either one/i)
    expect(s.screen.main?.does).toEqual({ press: 'test' })
  })

  test('it can land before its own answer arrives', () => {
    const s = sheet(one)
    s.go('create')
    s.press('create')
    s.end('create', { end: 'next' })
    s.press('check')
    s.end('check', { end: 'next' })
    s.press('approve')
    s.server({ now: { kind: 'waiting' } })
    s.server({ now: null, passkeys: [HERE, { ...OTHER, tested: false }] })
    s.end('approve', answered({ kind: 'waiting' }))
    expect(s.screen.key).toBe('added')
  })

  test('a closed prompt keeps the step, and says that nothing was approved', () => {
    const s = sheet(one)
    s.go('create')
    s.press('create')
    s.end('create', { end: 'next' })
    s.press('check')
    s.end('check', { end: 'cancelled' })
    expect(s.screen).toMatchObject({
      key: 'check',
      note: 'Nothing was approved.',
    })
  })

  test('a password manager that holds one already asks for another place', () => {
    const s = sheet(one)
    s.go('create')
    s.press('create')
    s.end('create', { end: 'held' })
    expect(s.screen.key).toBe('same')
    expect(s.screen.main?.does).toEqual({ go: 'create' })
  })

  test('is not offered while adding is off', () => {
    const s = sheet({ ...one, addEnabled: false })
    expect(s.screen.main).toBeNull()
    expect(s.text).toContain('A backup passkey cannot be added right now.')
  })
})

describe('removing a lost one', () => {
  test('is offered on the passkey that is not in use here, and only there', () => {
    const lost = (mine: MyPasskeys) =>
      sheet(mine).screen.rows.map((row) => row.lost !== null)
    expect(lost(two)).toEqual([false, true])
    expect(lost(one)).toEqual([false])
    // Signed in another way: no passkey here could approve it.
    expect(
      lost({ ...two, passkeys: [{ ...HERE, here: false }, OTHER] })
    ).toEqual([false, false])
  })

  test('goes through its steps and ends with what was proven', () => {
    const s = sheet(two)
    s.look({ lost: 'b' })
    expect(s.screen).toMatchObject({ key: 'reading', waits: true, main: null })
    s.looked(step(0, 3))
    expect(s.screen.main?.label).toBe('Approve step 1 of 3')
    expect(s.text).toContain(
      'Finish all 3 steps in one go. If you stop, a later step can cost more and may have to wait.'
    )
    s.press('remove')
    s.end('remove', answered({ kind: 'waiting' }))
    s.server({ now: { kind: 'waiting' }, passkeys: [HERE] })
    expect(s.screen).toMatchObject({ key: 'waiting', reads: null })
    // Confirmed: the live read says only that the account is still closed.
    s.server({ now: closed() })
    expect(s.screen).toMatchObject({
      heading: 'Tipping is on hold',
      waits: true,
      main: null,
      reads: 'open',
    })
    s.look('open')
    s.looked(step(1, 3))
    expect(s.screen).toMatchObject({ key: 'step-2', heading: 'Step 2 of 3' })
    expect(s.screen.main?.label).toBe('Approve step 2 of 3')
    // Confirmed before the answer came: the answer itself names the next.
    s.press('remove')
    s.server({ now: { kind: 'waiting' } })
    s.end('remove', answered(step(2, 3)))
    s.server({ now: closed() })
    expect(s.screen).toMatchObject({ key: 'step-3', reads: null })
    expect(s.text).not.toContain('in one go')
    s.press('remove')
    s.server({ now: { kind: 'waiting' } })
    s.end(
      'remove',
      answered({ kind: 'done', action: 'remove', onlyStayKeyVerified: true })
    )
    // The proof stands while the list says the same.
    s.server({ now: null })
    expect(s.screen).toMatchObject({ key: 'removed', lines: [ONLY_YOURS] })
    // The person goes on: the ended change is not said again.
    s.go('home')
    expect(s.screen.key).toBe('home')
  })

  test('one step says once, and no line about more steps', () => {
    const s = sheet(two)
    s.look({ lost: 'b' })
    s.looked(step(0, 1))
    expect(s.screen.main?.label).toBe('Remove the passkey')
    expect(s.text).toContain('You approve this once')
    expect(s.text).not.toContain('in one go')
  })

  test('without proof the end says only that the passkey is removed', () => {
    const s = sheet(two)
    s.look({ lost: 'b' })
    s.looked(step(0, 1))
    s.press('remove')
    s.end('remove', answered({ kind: 'waiting' }))
    s.server({ now: { kind: 'waiting' } })
    s.server({ now: null, passkeys: [HERE] })
    expect(s.screen.lines).toEqual([ANSWERS.removed])
  })

  test('a sheet opened during a removal says its end too', () => {
    const s = sheet({ ...one, now: { kind: 'waiting' } })
    s.server({ now: null })
    expect(s.screen.key).toBe('home')
    const other = sheet({ ...two, now: { kind: 'waiting' } })
    other.server({ now: null, passkeys: [HERE] })
    expect(other.screen).toMatchObject({
      key: 'removed',
      lines: [ANSWERS.removed],
    })
  })

  test('the proof ends with a passkey that comes after it', () => {
    const s = afterRemoving({
      kind: 'done',
      action: 'remove',
      onlyStayKeyVerified: true,
    })
    s.server({ passkeys: [HERE] })
    expect(s.text).toContain(ONLY_YOURS)
    s.server({ now: closed('outside') })
    expect(s.text).not.toContain(ONLY_YOURS)
    s.server({ now: null, passkeys: [HERE, OTHER] })
    expect(s.text).not.toContain(ONLY_YOURS)
  })

  test('a removal that ended before the sheet opened is not said', () => {
    expect(
      sheet({
        ...one,
        now: { kind: 'done', action: 'remove', onlyStayKeyVerified: true },
      }).screen.key
    ).toBe('home')
  })
})

describe('two tabs', () => {
  test('a change that begins elsewhere takes the place of what stood here', () => {
    const s = sheet(two)
    s.look({ lost: 'b' })
    s.looked(step(0, 1))
    s.server({ now: { kind: 'waiting' } })
    expect(s.screen.key).toBe('waiting')
  })

  test('a removal that another tab has begun takes the place of a plan here', () => {
    const s = sheet(two)
    s.look({ lost: 'b' })
    s.looked(step(0, 2))
    s.server({ now: closed(), passkeys: [HERE] })
    expect(s.screen).toMatchObject({ key: 'unfinished-reading', reads: 'open' })
  })

  test('a plan with no step done, from another tab, changes nothing here', () => {
    const s = sheet(two)
    s.server({ now: step(0, 2) })
    expect(s.screen.key).toBe('home')
  })

  test('an answer to an earlier press never outlives the server’s newer word', () => {
    const s = afterRemoving({
      kind: 'retry_later',
      context: 'lost',
      lostStillWorks: true,
    })
    s.server({ now: { kind: 'waiting' } })
    expect(s.screen.key).toBe('waiting')
  })

  test('one press at a time, and a late end of another press does nothing', () => {
    const s = sheet(two)
    s.look({ lost: 'b' })
    s.looked(step(0, 1))
    s.press('remove')
    s.press('test')
    s.end('test', { end: 'cancelled' })
    expect(s.screen.main?.busy).toBe(true)
    expect(s.screen.note).toBeNull()
  })
})

describe('the lines that lead there', () => {
  const summary = (
    over: Partial<PasskeyBackupSummary>
  ): PasskeyBackupSummary => ({
    addEnabled: true,
    state: 'one',
    ...over,
  })

  test('the only-passkey sentence stands for one passkey only', () => {
    expect(passkeysSentence(null)).toBeNull()
    expect(passkeysSentence(summary({}))).toBeNull()
    for (const state of [
      'unproven',
      'two',
      'closed_removal',
      'closed_outside',
    ] as const)
      for (const closedMode of ['act', 'wait'] as const)
        expect(passkeysSentence(summary({ state, closedMode }))).toEqual(
          expect.not.stringMatching(/only key|safe/)
        )
  })

  test('an open removal never sounds finished', () => {
    for (const state of ['closed_removal', 'closed_outside'] as const)
      for (const closedMode of ['act', 'wait'] as const) {
        const s = summary({ state, closedMode })
        expect(passkeysSentence(s)).toContain(
          'Another passkey may still be able to move your balance on Stellar testnet.'
        )
        expect(rowLine(s)).not.toMatch(/\d passkey/)
      }
  })

  test('the row says what goes on where there is nothing to do', () => {
    const wait = (state: PasskeyBackupSummary['state']) =>
      rowLine(summary({ state, closedMode: 'wait' }))
    expect(wait('closed_removal')).toBe('Removing a passkey')
    expect(wait('closed_outside')).toBe('Being checked')
  })

  test('the row says what to do next', () => {
    expect(rowLine(summary({}))).toBe('1 passkey · Add a backup')
    expect(rowLine(summary({ addEnabled: false }))).toBe('1 passkey')
    expect(rowLine(summary({ state: 'unproven' }))).toBe(
      '2 passkeys · Test your backup'
    )
  })

  test('a backend that sends nothing, or a state not known here, shows no row', () => {
    for (const value of [undefined, null, false, {}, { state: 'three' }])
      expect(passkeySummary(value)).toBeNull()
  })

  test('the balance offers a press only where there is one', () => {
    for (const cause of ['removal', 'outside'] as const) {
      expect(stoppedWords({ cause, mode: 'act' }).label).not.toBeNull()
      expect(stoppedWords({ cause, mode: 'wait' }).label).toBeNull()
      for (const mode of ['act', 'wait'] as const)
        expect(stoppedWords({ cause, mode }).body).not.toMatch(
          /safe|tomorrow|used up|ready to tip/i
        )
    }
  })
})

describe('what a prompt needs', () => {
  test('its button waits until that is here, and again when it ran out', () => {
    const s = sheet(one)
    s.go('create')
    expect(s.screen.main).toMatchObject({ busy: true })
    s.ready('create')
    expect(s.screen.main).toMatchObject({ busy: false })
    s.lapsed()
    expect(s.screen.main).toMatchObject({ busy: true })
  })

  test('what one prompt has opens no other one', () => {
    const s = sheet(one)
    s.go('create')
    s.ready('create')
    s.press('create')
    s.end('create', { end: 'next' })
    expect(s.screen).toMatchObject({ key: 'check', main: { busy: true } })
  })

  test('a closed prompt can be opened again at once', () => {
    const s = sheet(one)
    s.go('create')
    s.ready('create')
    s.press('create')
    s.end('create', { end: 'cancelled' })
    expect(s.screen).toMatchObject({
      note: 'Nothing was approved.',
      main: { busy: false },
    })
  })

  test('one that ran out in the press is asked for again, and nothing is said', () => {
    const s = sheet(one)
    s.go('create')
    s.ready('create')
    s.press('create')
    s.end('create', { end: 'stale' })
    expect(s.screen).toMatchObject({
      key: 'create',
      note: null,
      main: { busy: true },
    })
  })

  test('an older sign-in is confirmed in place, then the backup is created', () => {
    const s = sheet(one)
    s.go('create')
    s.ready('create', {
      answer: { kind: 'sign_in_again', why: 'fresh_required' },
    })
    expect(s.screen).toMatchObject({
      key: 'confirm',
      main: { label: 'Confirm your passkey', does: { press: 'confirm' } },
    })
    s.ready('confirm')
    s.press('confirm')
    s.end('confirm', { end: 'next' })
    expect(s.screen).toMatchObject({ key: 'create', main: { busy: true } })
  })

  test('a session that ended asks for a sign-in', () => {
    const s = sheet(one)
    s.go('create')
    s.ready('create', {
      answer: { kind: 'sign_in_again', why: 'session_ended' },
    })
    expect(s.screen.main?.does).toEqual({ sign: 'in' })
  })

  test('a removal that changed meanwhile shows its new step', () => {
    const s = sheet({ ...one, now: closed() })
    s.look('open')
    s.looked(step(1, 3))
    s.ready('remove', { until: 1, step: step(1, 2) })
    expect(s.screen.main).toMatchObject({
      label: 'Approve step 2 of 2',
      busy: false,
    })
  })
})

describe('a passkey that was made', () => {
  const made = (upTo: 'check' | 'approve') => {
    const s = sheet(one)
    s.go('create')
    s.press('create')
    s.end('create', { end: 'next' })
    if (upTo === 'check') return s
    s.press('check')
    s.end('check', { end: 'next' })
    return s
  }

  test('is gone on with after Back, not made a second time', () => {
    for (const upTo of ['check', 'approve'] as const) {
      const s = made(upTo)
      s.go('home')
      s.go('create')
      expect(s.screen.key).toBe(upTo)
    }
  })

  test('is approved again where the approval did not go through', () => {
    const s = made('approve')
    s.press('approve')
    s.end('approve', answered({ kind: 'retry_now', lostStillWorks: false }))
    expect(s.screen.key).toBe('unchanged')
    s.go('create')
    expect(s.screen.key).toBe('approve')
  })

  test('is not used where it was refused or ran out', () => {
    const refused = made('check')
    refused.press('check')
    refused.end('check', answered({ kind: 'retry_now', lostStillWorks: false }))
    refused.go('create')
    expect(refused.screen.key).toBe('create')

    const late = made('approve')
    late.ready('approve', {
      answer: { kind: 'retry_now', lostStillWorks: false },
    })
    late.go('create')
    expect(late.screen.key).toBe('create')
  })
})

describe('a closed account', () => {
  test('is read by itself, for what is open', () => {
    expect(sheet({ ...one, now: closed() }).screen.reads).toBe('open')
    expect(sheet({ ...one, now: closed('outside') }).screen.reads).toBe(
      'account'
    )
    // Nothing to do there: nothing to read.
    expect(
      sheet({
        ...one,
        now: { ...UNFINISHED_ALL[0]!, mode: 'wait' },
      }).screen.reads
    ).toBeNull()
  })

  test('is not read again and again where nothing can be done today', () => {
    for (const kind of ['retry_later', 'retry_tomorrow'] as const) {
      const s = sheet({ ...one, now: closed() })
      s.look('open')
      s.looked({ kind, context: 'lost', lostStillWorks: false })
      expect(s.screen).toMatchObject({
        heading: 'Tipping is on hold',
        reads: null,
        main: { does: { look: 'open' } },
      })
      expect(s.text).not.toMatch(/nothing changed/i)
    }
  })

  test('with no clear answer can be read again by a press', () => {
    for (const [cause, at] of [
      ['removal', 'open'],
      ['outside', 'account'],
    ] as const) {
      const s = sheet({ ...one, now: closed(cause) })
      s.look(at)
      s.looked(null)
      expect(s.screen).toMatchObject({
        key: 'unclear',
        reads: null,
        main: { does: { look: at } },
      })
    }
  })

  test('that turns out to have nothing open goes to the first screen', () => {
    const s = sheet({ ...one, now: closed() })
    s.look('open')
    s.server({ now: null })
    s.looked('none')
    expect(s.screen.key).toBe('home')
  })
})

test('a test with the wrong passkey says so, and can be pressed again', () => {
  const s = sheet({ ...one, passkeys: [HERE, { ...OTHER, tested: false }] })
  s.go('test')
  s.ready('test')
  s.press('test')
  s.end('test', answered({ kind: 'needs_test' }))
  expect(s.screen).toMatchObject({
    key: 'test',
    note: 'That was not your backup passkey.',
    main: { does: { press: 'test' } },
  })
})
