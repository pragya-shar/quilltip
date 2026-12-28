import { describe, expect, test } from 'vitest'
import { stoppedWords } from '../../components/pocket/stoppedWords'
import {
  FLOW_START,
  flowNext,
  type Flow,
  type FlowEvent,
  type Goal,
  type Look,
  type Looked,
  type PressEnd,
  type Ready,
} from '../../components/you/passkeys/flow'
import {
  askKey,
  isNamed,
  standing,
  type Ask,
  type Plan,
  type Prepared,
  type PromptStep,
  type Removing,
  type Standing,
} from '../../components/you/passkeys/prepared'
import {
  passkeysSentence,
  rowLine,
} from '../../components/you/passkeys/rowWords'
import { screenOf, wantedBy } from '../../components/you/passkeys/screens'
import { createSheet } from '../../components/you/passkeys/sheet'
import {
  ANSWERS,
  BEFORE_ADDING,
  NEXT_STEP,
  ONLY_HERE,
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
import { madeOf, preparedFor } from '../../e2e/fixtures/you/prepared'

type OwnPasskey = MyPasskeys['passkeys'][number]

const HERE: OwnPasskey = { id: 'a', here: true, tested: true, addedAt: 0 }
const OTHER: OwnPasskey = { id: 'b', here: false, tested: true, addedAt: 1 }
const one: MyPasskeys = { addEnabled: true, passkeys: [HERE], now: null }
const two: MyPasskeys = { ...one, passkeys: [HERE, OTHER] }
const step = (
  doneCount: number,
  totalToday: number,
  remainingTomorrow = 0
): BackupAnswer => ({
  kind: 'next_step',
  doneCount,
  totalToday,
  remainingTomorrow,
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
    // No prompt is remembered for an answer that no longer stands.
    if (!flow.said) expect(flow.about).toBeNull()
    // Beside the way out of this session there is nothing else to press.
    const { main, back, rows } = screenOf(mine, flow)
    if (main && 'sign' in main.does) expect([back, rows]).toEqual([null, []])
  }
  send({ type: 'read', passkeys: mine })
  return {
    server(next: Partial<MyPasskeys>) {
      mine = { ...mine, ...next }
      send({ type: 'read', passkeys: mine })
    },
    go: (to: Goal) => send({ type: 'go', to, passkeys: mine }),
    look: (at: Look) => send({ type: 'look', at }),
    looked: (answer: Looked['answer'], added?: boolean) =>
      send({ type: 'looked', answer, added }),
    /** What the button of this screen needs has come. */
    ready: (step?: BackupAnswer) =>
      send({
        type: 'ready',
        step: wantedBy(screenOf(mine, flow))!.step,
        result: { held: preparedFor(wantedBy(screenOf(mine, flow))!, 1), step },
      }),
    refused: (answer: BackupAnswer | null) =>
      send({
        type: 'ready',
        step: wantedBy(screenOf(mine, flow))!.step,
        result: { answer },
      }),
    lapsed: () => send({ type: 'lapsed' }),
    press: (name: PromptStep) => send({ type: 'press', step: name }),
    end: (name: PromptStep, result: PressEnd) =>
      send({ type: 'end', step: name, result }),
    /** A prompt that makes or uses the new passkey went well. */
    next(name: 'create' | 'check') {
      const made =
        flow.made ??
        madeOf(
          (
            preparedFor({ step: 'create' }, 1) as Extract<
              Prepared,
              { step: 'create' }
            >
          ).begun
        )
      send({
        type: 'end',
        step: name,
        result: {
          end: 'next',
          made: { ...made, step: name === 'create' ? 'check' : 'approve' },
        },
      })
    },
    get screen() {
      return screenOf(mine, flow)
    },
    /** The same in a browser that has no passkeys. */
    screenWithoutPasskeys: () => screenOf(mine, flow, false),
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
/** The live read's word for a closed account. */
const closed = (
  cause: Unfinished['cause'] = 'removal',
  mode: Unfinished['mode'] = 'act'
): BackupAnswer => ({
  kind: 'unfinished_removal',
  variant: 'chain_unreadable',
  costReason: false,
  cause,
  mode,
})
/** The same account once it was read. */
function stands(answer: Unfinished, added = false, mine = one) {
  const s = sheet({ ...mine, now: closed(answer.cause, answer.mode) })
  s.look(answer.cause === 'removal' ? 'open' : 'account')
  s.looked(answer, added)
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
const left = (step: number, today: number, tomorrow = 0): BackupAnswer => ({
  kind: 'waiting',
  left: { step, today, tomorrow },
})
const ALL: BackupAnswer[] = [
  { kind: 'waiting' },
  left(1, 3),
  left(1, 1, 1),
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
  { kind: 'sign_in_again' },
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
      ...UNFINISHED_ALL.map((a) => stands(a)),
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
    s.next('create')
    expect(s.screen.key).toBe('check')
    s.press('check')
    s.next('check')
    expect(s.screen.key).toBe('approve')
    s.press('approve')
    s.end('approve', answered({ kind: 'waiting' }))
    s.server({ now: { kind: 'waiting' } })
    expect(s.screen).toMatchObject({ key: 'waiting', main: null, waits: true })
    s.server({ now: null, passkeys: [HERE, { ...OTHER, tested: false }] })
    expect(s.screen.heading).toBe('Backup passkey added')
    expect(s.screen.main?.does).toMatchObject({ press: { step: 'test' } })
    s.press('test')
    s.server({ passkeys: [HERE, OTHER] })
    s.end(
      'test',
      answered({ kind: 'done', action: 'add', onlyStayKeyVerified: false })
    )
    expect(s.screen).toMatchObject({
      key: 'added-tested',
      note: 'Your backup passkey opens this account.',
      main: null,
    })
  })

  test('a test that passed is not asked for again while the list is behind', () => {
    const s = sheet({ ...one, passkeys: [HERE, { ...OTHER, tested: false }] })
    expect(s.screen.main?.does).toEqual({ go: 'test' })
    expect(s.screen.rows[1]?.line).toContain('Not tested yet')
    s.go('test')
    expect(s.screen.main?.does).toMatchObject({ press: { step: 'test' } })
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
    expect(s.screen.main?.does).toMatchObject({ press: { step: 'test' } })
  })

  test('it can land before its own answer arrives', () => {
    const s = sheet(one)
    s.go('create')
    s.press('create')
    s.next('create')
    s.press('check')
    s.next('check')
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
    s.next('create')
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
    s.end('remove', answered(left(1, 3)))
    s.server({ now: left(1, 3), passkeys: [HERE] })
    expect(s.screen).toMatchObject({
      heading: 'Step 1 of 3 is on its way',
      lines: ['Stay here. Step 2 comes next.'],
      waits: true,
      reads: null,
    })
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
    expect(s.screen).toMatchObject({
      key: 'step-2-of-3-0',
      heading: 'Step 2 of 3',
    })
    expect(s.screen.main?.label).toBe('Approve step 2 of 3')
    // Confirmed before the answer came: the answer itself names the next.
    s.press('remove')
    s.server({ now: { kind: 'waiting' } })
    s.end('remove', answered(step(2, 3)))
    s.server({ now: closed() })
    expect(s.screen).toMatchObject({ key: 'step-3-of-3-0', reads: null })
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

  test.each([
    // Right after "tipping is on hold until it is removed".
    ['a lost one', { lost: 'b' }, 'Remove the passkey', 'Until then, '],
    ['an added one', 'added', 'Remove that passkey', 'Until it is removed, '],
  ] as const)(
    'one step says once, and no line about more steps: %s',
    (_, plan, label, until) => {
      /** What stands before the first approval. */
      const before = (today: number, tomorrow = 0) => {
        const s =
          plan === 'added'
            ? sheet({ ...one, now: closed('outside') })
            : sheet(two)
        s.look(plan)
        s.looked(step(0, today, tomorrow))
        return s
      }
      const only = before(1)
      expect(only.screen.main?.label).toBe(label)
      expect(only.text).toContain(until)
      expect(only.text).toContain('You approve this once')
      expect(only.text).not.toMatch(/every step|in one go/)
      // One of them today is not all of them.
      for (const more of [before(3), before(1, 1)]) {
        expect(more.text).toContain('Until every step is done, ')
        expect(more.text).not.toMatch(/Until (it is removed|then)|once/)
      }
      expect(before(1, 1).text).toContain('can only be done tomorrow')
      expect(before(3).text).toContain('Finish all 3 steps in one go.')
    }
  )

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

describe('a change that ends with no answer here', () => {
  const waiting: BackupAnswer = { kind: 'waiting' }

  test('a removal that did not go through is said, and the lost passkey still works', () => {
    const s = afterRemoving(waiting)
    // The server closes the account, and takes the lost one off the list.
    s.server({ now: waiting, passkeys: [HERE] })
    expect(s.screen.key).toBe('waiting')
    s.server({ now: null, passkeys: [HERE, OTHER] })
    expect(s.text).toBe(
      'Nothing changed This did not go through, and nothing changed. The lost passkey still works.'
    )
    expect(s.screen).toMatchObject({
      main: { label: 'Try again', does: { look: { lost: 'b' } } },
      back: { does: { go: 'home' } },
    })
    // Trying again begins anew.
    s.look({ lost: 'b' })
    expect(s.screen.key).toBe('reading')
    s.looked(step(0, 1))
    expect(s.screen.key).toBe('review-1-0')
  })

  test('a removal prepared anew with other steps is another screen, and one with the same is not', () => {
    const s = sheet(two)
    s.look({ lost: 'b' })
    const reviewed = (next: BackupAnswer) => {
      s.ready(next)
      return [s.screen.key, s.screen.main?.label]
    }
    s.looked(step(0, 1))
    expect(s.screen.main?.label).toBe('Remove the passkey')
    const { key } = s.screen
    s.lapsed()
    expect(reviewed(step(0, 1))).toEqual([key, 'Remove the passkey'])
    // Before the first one runs out too: its button never waited.
    const other = reviewed(step(0, 2))
    expect(other).toEqual(['review-2-0', 'Approve step 1 of 2'])
    expect(other[0]).not.toBe(key)
    // One for today and one for tomorrow: the words are others again.
    expect(reviewed(step(0, 1, 1))).toEqual([
      'review-1-1',
      'Remove the passkey',
    ])
  })

  test('so is a step of an open removal', () => {
    const s = sheet({ ...two, passkeys: [HERE], now: closed() })
    s.look('open')
    s.looked(step(1, 2))
    const { key } = s.screen
    s.ready(step(1, 2))
    expect(s.screen.key).toBe(key)
    s.ready(step(1, 3))
    expect(s.screen).toMatchObject({
      key: 'step-2-of-3-0',
      heading: 'Step 2 of 3',
    })
    expect(s.screen.key).not.toBe(key)
    s.ready(step(1, 2, 1))
    expect(s.screen.key).toBe('step-2-of-2-1')
  })

  test('a backup that did not go through is said', () => {
    const s = sheet(one)
    s.go('create')
    for (const name of ['create', 'check'] as const) {
      s.press(name)
      s.next(name)
    }
    s.press('approve')
    s.end('approve', answered(waiting))
    s.server({ now: waiting })
    s.server({ now: null })
    expect(s.text).toBe(
      'Nothing changed This did not go through, and nothing changed.'
    )
    expect(s.screen.main).toMatchObject({
      label: 'Try again',
      does: { go: 'create' },
    })
  })

  test('nothing has ended before the server knew of it', () => {
    expect(afterRemoving(waiting).screen.key).toBe('waiting')
    expect(afterRemoving(step(1, 3)).screen.key).toBe('step-2-of-3-0')
    // Nor after another change that this sheet saw.
    const s = sheet({ ...two, now: waiting })
    s.server({ now: null })
    s.look({ lost: 'b' })
    s.looked(step(0, 3))
    expect(s.screen.key).toBe('review-3-0')
    s.press('remove')
    s.end('remove', answered(step(1, 3)))
    expect(s.screen.key).toBe('step-2-of-3-0')
  })

  test('with no answer at all, the list says how it ended', () => {
    const s = sheet(two)
    s.look({ lost: 'b' })
    s.looked(step(0, 1))
    s.press('remove')
    s.end('remove', { end: 'silent' })
    expect(s.screen.key).toBe('unclear')
    s.server({ now: waiting, passkeys: [HERE] })
    s.server({ now: null, passkeys: [HERE, OTHER] })
    expect(s.screen.key).toBe('unchanged')
  })

  test('a change from another tab is not taken for one that was approved here', () => {
    const elsewhere = (s: ReturnType<typeof sheet>) => {
      s.server({ now: waiting })
      s.server({ now: null })
      return s.screen.key
    }
    const closedPrompt = sheet(one)
    closedPrompt.go('create')
    for (const name of ['create', 'check'] as const) {
      closedPrompt.press(name)
      closedPrompt.next(name)
    }
    closedPrompt.press('approve')
    closedPrompt.end('approve', { end: 'cancelled' })
    expect(elsewhere(closedPrompt)).toBe('approve')

    const testing = sheet({
      ...two,
      passkeys: [HERE, { ...OTHER, tested: false }],
    })
    testing.go('test')
    testing.press('test')
    testing.end('test', answered({ kind: 'needs_test' }))
    expect(elsewhere(testing)).toBe('test')

    // Nor for one that ended before.
    const over = afterRemoving(waiting)
    over.server({ now: waiting, passkeys: [HERE] })
    over.server({ now: null, passkeys: [HERE, OTHER] })
    over.go('home')
    expect(elsewhere(over)).toBe('home')
    const begun = sheet({ ...one, now: closed() })
    begun.look('open')
    begun.looked(step(1, 2))
    begun.server({ now: null })
    begun.go('home')
    expect(elsewhere(begun)).toBe('home')
  })

  test('a new plan knows nothing of the removal before it', () => {
    const s = sheet({ ...two, now: closed() })
    s.look('open')
    s.looked(step(1, 2))
    // Nothing to go on with any more.
    s.look('open')
    s.looked('none')
    s.server({ now: null })
    s.look({ lost: 'b' })
    s.looked(step(0, 1))
    s.press('remove')
    s.end('remove', answered(waiting))
    s.server({ now: waiting, passkeys: [HERE] })
    s.server({ now: null, passkeys: [HERE, OTHER] })
    expect(s.screen.key).toBe('unchanged')
  })

  test('a passkey that came while the sheet was open can be lost and removed', () => {
    const s = sheet(one)
    s.server({ passkeys: [HERE, OTHER] })
    expect(s.screen.key).toBe('home')
    s.look({ lost: 'b' })
    s.looked(step(0, 1))
    s.press('remove')
    s.end('remove', answered(waiting))
    s.server({ now: waiting, passkeys: [HERE] })
    s.server({ now: null })
    expect(s.screen.key).toBe('removed')
  })

  test.each([true, false])(
    'a passkey that comes back to the list is no new backup (tested: %s)',
    (tested) => {
      // Opened while the removal was on its way, which then did not go through.
      const s = sheet({ ...one, now: waiting })
      s.server({ now: null, passkeys: [HERE, { ...OTHER, tested }] })
      expect(s.text).not.toMatch(/added/i)
      expect(s.screen.rows).toHaveLength(2)
    }
  )

  test('a removal that was gone on with in another sheet says its end', () => {
    for (const mine of [one, two]) {
      const s = sheet({ ...mine, now: closed() })
      s.look('open')
      s.looked(step(1, 2))
      s.press('remove')
      s.end('remove', answered(waiting))
      s.server({ now: waiting })
      s.server({ now: null })
      expect(s.screen).toMatchObject({
        key: 'removed',
        lines: [ANSWERS.removed],
      })
      s.go('home')
      expect(s.screen.key).toMatch(/^home/)
    }
  })
})

describe('while an approval is still missing', () => {
  test('no screen says that the sheet can be closed', () => {
    for (const [answer, lines] of [
      [left(1, 3), ['Stay here. Step 2 comes next.']],
      [
        left(1, 2, 1),
        [
          'Stay here. Step 2 comes next.',
          'One more step can only be done tomorrow.',
        ],
      ],
      [left(2, 2, 2), ['2 more steps can only be done tomorrow.']],
    ] as const) {
      // Pressed here, and the same in a sheet that is opened again.
      const pressed = afterRemoving(answer)
      const opened = sheet({ ...one, now: answer })
      for (const s of [pressed, opened]) {
        expect(s.screen.lines).toEqual(lines)
        expect(s.text).not.toMatch(/close this|by itself/i)
        expect(s.screen).toMatchObject({ main: null, waits: true })
      }
    }
    // After the last one it can.
    expect(afterRemoving({ kind: 'waiting' }).text).toContain(
      'Quilltip finishes this by itself, and you can close this.'
    )
  })
})

describe('a passkey added outside Quilltip', () => {
  const outside: Unfinished = {
    kind: 'unfinished_removal',
    variant: 'other_rule_active',
    costReason: false,
    cause: 'outside',
    mode: 'act',
  }

  test('is named and can be removed, or checked again', () => {
    const s = stands(outside, true)
    expect(s.text).toBe(
      'Tipping is on hold A passkey was added to this account outside Quilltip. It can move your money on Stellar testnet.'
    )
    expect(s.screen.main).toMatchObject({
      label: 'Remove that passkey',
      does: { look: 'added' },
    })
    expect(s.screen.back).toMatchObject({
      label: 'Check again',
      does: { look: 'account' },
    })
    // Only the pressed one is busy.
    s.look('account')
    expect(s.screen).toMatchObject({
      main: { busy: false },
      back: { busy: true },
    })
  })

  test('is offered only where the read says that it can be removed', () => {
    for (const a of UNFINISHED_ALL) {
      const without = stands(a)
      expect(without.text).not.toContain('was added')
      expect(without.screen.main?.label).not.toBe('Remove that passkey')
      if (a.cause === 'removal' || a.mode === 'wait')
        expect(stands(a, true).text).toBe(without.text)
    }
    // A later read says it is not so any more.
    const s = stands(outside, true)
    s.look('account')
    s.looked(outside)
    expect(s.text).not.toContain('was added')
  })

  test.each([1, 2])('goes, and %i of the person’s own stay', (own) => {
    const mine = own === 1 ? one : two
    const s = stands(outside, true, mine)
    s.look('added')
    expect(s.screen).toMatchObject({
      key: 'reading',
      heading: 'Remove that passkey',
      reads: null,
    })
    s.looked(step(0, 1))
    expect(s.screen).toMatchObject({
      heading: 'Remove that passkey',
      main: {
        label: 'Remove that passkey',
        does: { press: { step: 'remove', of: 'added' } },
      },
    })
    expect(s.text).toContain(
      'This removes only what was added outside Quilltip. Your own passkeys stay.'
    )
    expect(s.text).not.toMatch(/lost/i)
    s.press('remove')
    s.server({ now: { kind: 'waiting' } })
    s.end(
      'remove',
      answered({
        kind: 'done',
        action: 'remove',
        onlyStayKeyVerified: own === 1,
      })
    )
    s.server({ now: null })
    expect(s.screen).toMatchObject({
      key: 'removed',
      lines: [own === 1 ? ONLY_YOURS : ANSWERS.removed],
    })
    // With two passkeys there is no place for a new one.
    expect(s.screen.main === null).toBe(own === 2)
  })

  test.each([1, 2])(
    'that it is gone is said when the network confirms it later (%i own)',
    (own) => {
      const mine = own === 1 ? one : two
      const s = stands(outside, true, mine)
      s.look('added')
      s.looked(step(0, 1))
      s.press('remove')
      s.end('remove', answered({ kind: 'waiting' }))
      s.server({ now: { kind: 'waiting' } })
      expect(s.screen.key).toBe('waiting')
      s.server({ now: null })
      expect(s.screen).toMatchObject({
        key: 'removed',
        lines: [ANSWERS.removed],
      })
      s.go('home')
      expect(s.screen.key).toBe('home')
    }
  )

  test('its plan ends with nothing said where nothing was removed', () => {
    const s = stands(outside, true)
    s.look('added')
    s.looked(step(0, 1))
    s.server({ now: closed('outside') })
    expect(s.screen.key).not.toBe('removed')
    // Someone who only looked at the account hears of no removal.
    const seen = stands(outside, true)
    seen.server({ now: null })
    expect(seen.screen.key).toBe('home')
  })

  describe('and its removal did not go through', () => {
    /** Removed here, up to the press's end. */
    const pressed = (end: PressEnd = answered({ kind: 'waiting' })) => {
      const s = stands(outside, true)
      s.look('added')
      s.looked(step(0, 1))
      s.press('remove')
      if (end.end === 'answered') s.server({ now: { kind: 'waiting' } })
      s.end('remove', end)
      return s
    }
    /** The account is closed as before, and read again. */
    const reads = (s: ReturnType<typeof sheet>) => {
      s.server({ now: closed('outside') })
      s.look('account')
      s.looked(outside, true)
      return s.screen
    }

    test('it is offered again, and says why', () => {
      const s = pressed()
      expect(reads(s)).toMatchObject({
        key: 'unfinished-added',
        lines: [ANSWERS.unchanged, UNFINISHED.added],
      })
      // The next try starts with nothing said of the last one.
      s.look('added')
      s.looked(step(0, 1))
      expect(s.text).not.toContain(ANSWERS.unchanged)
      expect(reads(s).lines).toEqual([UNFINISHED.added])
    })

    test('nothing is said of it where nothing was approved', () => {
      for (const end of ['cancelled', 'stale'] as const)
        expect(reads(pressed({ end })).lines).toEqual([UNFINISHED.added])
    })

    test('nor after one that worked, when the account changes once more', () => {
      const done: BackupAnswer = {
        kind: 'done',
        action: 'remove',
        onlyStayKeyVerified: false,
      }
      for (const end of [done, { kind: 'waiting' } as const]) {
        const s = pressed(answered(end))
        s.server({ now: null })
        expect(s.screen.key).toBe('removed')
        expect(reads(s).lines).toEqual([UNFINISHED.added])
      }
    })

    test('nor of the removal of a lost one', () => {
      const s = sheet(two)
      s.look({ lost: 'b' })
      s.looked(step(0, 1))
      s.press('remove')
      s.server({ now: { kind: 'waiting' } })
      s.end('remove', answered({ kind: 'waiting' }))
      s.server({ now: null })
      expect(reads(s).lines).toEqual([UNFINISHED.added])

      // The same where the server refused it, and the account never closed.
      const refused = sheet(two)
      refused.look({ lost: 'b' })
      refused.looked(step(0, 1))
      refused.press('remove')
      refused.end(
        'remove',
        answered({ kind: 'retry_now', lostStillWorks: true })
      )
      expect(refused.text).toContain(ANSWERS.unchanged)
      expect(reads(refused).lines).toEqual([UNFINISHED.added])
    })
  })

  test('Back from its plan reads the account again', () => {
    const s = stands(outside, true)
    s.look('added')
    s.looked(step(0, 2))
    s.go('home')
    expect(s.screen).toMatchObject({
      key: 'unfinished-reading',
      reads: 'account',
    })
  })
})

test('a plan that another tab’s change ended does not wait for ever', () => {
  const s = sheet(two)
  s.look({ lost: 'b' })
  s.looked(step(0, 1))
  s.server({ now: { kind: 'waiting' } })
  s.server({ now: null })
  expect(s.screen.key).toBe('home')
})

test('where Quilltip can do nothing, there is a way to write to us', () => {
  const s = afterRemoving({ kind: 'cannot_here', reason: 'too_many_rules' })
  expect(s.screen.main).toMatchObject({
    label: 'Send feedback',
    does: { write: 'feedback' },
  })
})

test('how a closed account stands is said while the server’s word is the same', () => {
  const outside = { ...UNFINISHED_ALL[0]!, variant: 'other_rule_active' }
  for (const cause of ['removal', 'outside'] as const)
    for (const mode of ['act', 'wait'] as const) {
      const other = {
        cause: cause === 'removal' ? 'outside' : 'removal',
        mode: mode === 'act' ? 'wait' : 'act',
      } as const
      const answer = { ...outside, cause, mode } as Unfinished
      const same = stands(answer)
      same.server({ now: closed(cause, mode), passkeys: [HERE, OTHER] })
      expect(same.screen.key).toBe(
        `unfinished-${cause}-other_rule_active-${mode}`
      )
      for (const [c, m] of [
        [other.cause, mode],
        [cause, other.mode],
      ] as const) {
        const s = stands(answer)
        s.server({ now: closed(c, m) })
        expect(s.screen.key).toBe('unfinished-reading')
      }
    }
})

test('each step that waits is another screen', () => {
  const s = sheet({ ...one, now: left(1, 3) })
  const first = s.screen.key
  s.server({ now: left(2, 3) })
  expect(s.screen.key).not.toBe(first)
})

test('before adding, three things are said, and once it is added a fourth', () => {
  const s = sheet(one)
  s.go('create')
  // Whole: a person who adds a backup reads each of them.
  expect(s.screen.lines).toEqual([
    BEFORE_ADDING.apart,
    BEFORE_ADDING.control,
    BEFORE_ADDING.asks,
  ])
  expect(s.text).not.toContain(ONLY_HERE)
  for (const [tested, key] of [
    [false, 'added'],
    [true, 'added-tested'],
  ] as const) {
    const end = sheet(one)
    end.go('create')
    for (const name of ['create', 'check'] as const) {
      end.press(name)
      end.next(name)
    }
    end.press('approve')
    end.end(
      'approve',
      answered({ kind: 'done', action: 'add', onlyStayKeyVerified: false })
    )
    end.server({ passkeys: [HERE, { ...OTHER, tested }] })
    expect(end.screen.key).toBe(key)
    expect(end.screen.lines.at(-1)).toBe(ONLY_HERE)
  }
})

describe('the account is read before the live read shows how a change ended', () => {
  test('a removal that went through is not called unchanged', () => {
    const s = sheet({ ...two, now: closed('outside') })
    s.look('added')
    s.looked(step(0, 1))
    s.press('remove')
    s.end(
      'remove',
      answered({ kind: 'done', action: 'remove', onlyStayKeyVerified: false })
    )
    expect(s.screen.reads).toBe('account')
    s.look('account')
    s.looked('none')
    s.server({ now: null })
    expect(s.screen.key).toBe('removed')
  })

  test('a backup with no clear answer goes on where it was', () => {
    const s = sheet(one)
    s.go('create')
    s.press('approve')
    s.end('approve', { end: 'silent' })
    expect(s.screen.key).toBe('unclear')
    s.look('account')
    s.looked('none')
    expect(s.screen).toMatchObject({
      key: 'unchanged',
      main: { label: 'Try again', does: { go: 'create' } },
    })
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
    s.ready()
    expect(s.screen.main).toMatchObject({ busy: false })
    s.lapsed()
    expect(s.screen.main).toMatchObject({ busy: true })
  })

  test('what one prompt has opens no other one', () => {
    const s = sheet(one)
    s.go('create')
    s.ready()
    s.press('create')
    s.next('create')
    expect(s.screen).toMatchObject({ key: 'check', main: { busy: true } })
  })

  test('a closed prompt can be opened again at once', () => {
    const s = sheet(one)
    s.go('create')
    s.ready()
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
    s.ready()
    s.press('create')
    s.end('create', { end: 'stale' })
    expect(s.screen).toMatchObject({
      key: 'create',
      note: null,
      main: { busy: true },
    })
  })

  test('a session that ended asks for a sign-in', () => {
    const s = sheet(one)
    s.go('create')
    s.refused({ kind: 'sign_in_again' })
    expect(s.screen.lines).toEqual([
      'Sign out, then sign in with a passkey you still have, here or on another device.',
    ])
    expect(s.screen.main?.does).toEqual({ sign: 'out' })
  })

  test('a removal that changed meanwhile shows its new step', () => {
    const s = sheet({ ...one, now: closed() })
    s.look('open')
    s.looked(step(1, 3))
    s.ready(step(1, 2))
    expect(s.screen.main).toMatchObject({
      label: 'Approve step 2 of 2',
      busy: false,
    })
  })
})

/** The sheet itself, over a source that answers when the test says so. */
describe('the sheet and its requests', () => {
  type Asked = { ask: Ask; signal: AbortSignal; reply: (it: Ready) => void }
  function open(mine: MyPasskeys) {
    const asked: Asked[] = []
    const pressed: Prepared[] = []
    const left: Standing[] = []
    let now = mine
    const store = createSheet(
      {
        usePasskeys: () => ({ status: 'loading' }),
        ready: (ask, _held, signal) =>
          new Promise((reply) => asked.push({ ask, signal, reply })),
        press: (held) => {
          pressed.push(held)
          return new Promise(() => {})
        },
        look: async (at) => ({
          answer: step(0, 1),
          held: preparedFor({ step: 'remove', of: at as Plan }, FAR),
        }),
        letGo: (it) => void left.push(it),
        useSignOut: () => async () => {},
      },
      mine
    )
    return {
      store,
      asked,
      pressed,
      left,
      server(next: Partial<MyPasskeys>) {
        now = { ...now, ...next }
        store.read(now)
      },
      /** What the button of this screen would do, as it is drawn now. */
      drawn() {
        const does = screenOf(now, store.flow()).main!.does
        if (!('press' in does)) throw new Error('no prompt here')
        return does
      },
      /** The answer to the newest request, for as long as it says. */
      async answer(until = FAR) {
        const { ask, reply } = asked.at(-1)!
        const held = preparedFor(ask, until)
        reply({ held })
        await settled()
        return held
      },
    }
  }
  const FAR = Date.now() + 3_600_000
  const settled = () => new Promise((done) => setTimeout(done))
  /** The removal of a lost passkey, up to its review. */
  async function review() {
    const s = open(two)
    await s.store.look({ lost: 'b' })
    return s
  }

  test('a button opens a prompt for what it was drawn with, or none', async () => {
    const s = open(one)
    s.store.act({ go: 'create' })
    void s.store.prepare()
    await s.answer()
    const earlier = s.drawn()
    s.store.lapse()
    s.store.act(earlier)
    void s.store.prepare()
    await s.answer()
    s.store.act(earlier)
    expect(s.pressed).toEqual([])
    const now = s.drawn()
    expect(now.held).not.toBe(earlier.held)
    s.store.act(now)
    // The second one of a double press, too.
    s.store.act(now)
    expect(s.pressed).toHaveLength(1)
    expect(s.pressed[0]).toBe(now.held)
  })

  test('one thing is asked for once', async () => {
    const s = open(one)
    s.store.act({ go: 'create' })
    void s.store.prepare()
    void s.store.prepare()
    expect(s.asked).toHaveLength(1)
  })

  test('what a new passkey needs is kept over "Back"', async () => {
    const s = open(one)
    s.store.act({ go: 'create' })
    void s.store.prepare()
    const held = await s.answer()
    s.store.act({ go: 'home' })
    s.store.act({ go: 'create' })
    expect(s.drawn().held).toBe(held)
    expect(s.left).toEqual([])
  })

  test('a review that another tab’s removal ended lets go of its change', async () => {
    const s = await review()
    const { held } = s.drawn()
    expect(held).not.toBeNull()
    expect(s.left).toEqual([])
    s.server({ now: closed('removal') })
    expect(s.store.flow().held).toBeNull()
    expect(s.left).toEqual(standing({ held }))
  })

  test('the next screen does not wait for what the last one asked for', async () => {
    const s = await review()
    s.store.lapse()
    void s.store.prepare()
    s.server({ now: step(1, 3) })
    void s.store.prepare()
    expect(s.asked.map((it) => it.ask)).toEqual([
      { step: 'remove', of: { lost: 'b' } },
      { step: 'remove', of: 'open' },
    ])
    expect(s.asked.map((it) => it.signal.aborted)).toEqual([true, false])
    // The late answer of the last one is let go, and enters nothing.
    const late = preparedFor(s.asked[0]!.ask, FAR)
    s.asked[0]!.reply({ held: late })
    await settled()
    expect(s.left).toContainEqual(standing({ held: late })[0])
    expect(s.drawn().held).toBeNull()
    const held = await s.answer()
    expect(s.drawn().held).toBe(held)
  })

  test('what can still be approved is not lost with a read that failed', async () => {
    const s = await review()
    const { held } = s.drawn()
    void s.store.prepare()
    s.asked[0]!.reply({ answer: null })
    await settled()
    expect(s.drawn().held).toBe(held)
    // Once it ran out, the answer counts.
    s.store.lapse()
    void s.store.prepare()
    s.asked[1]!.reply({ answer: null })
    await settled()
    expect(s.store.flow().held).toBeNull()
    expect(s.left).toEqual(standing({ held }))
  })
})

describe('the last check before a prompt', () => {
  const removal = (
    of: Removing,
    reason: 'lost' | 'replace' | 'stray',
    passkeyId: string | null
  ) =>
    ({
      step: 'remove',
      of,
      until: 1,
      change: { opId: 'op', names: { reason, passkeyId } },
    }) as unknown as Prepared

  test('a removal is the one the screen names', () => {
    const names = [
      ['lost', 'b'],
      ['lost', 'a'],
      ['lost', 'gone'],
      ['lost', null],
      ['replace', 'b'],
      ['replace', 'gone'],
      ['stray', null],
      ['stray', 'b'],
    ] as const
    const good = (of: Removing) =>
      names
        .filter(([reason, id]) => isNamed(removal(of, reason, id), two))
        .map(([reason, id]) => `${reason} ${id}`)
    expect(good({ lost: 'b' })).toEqual(['lost b'])
    expect(good('added')).toEqual(['stray null'])
    // One that has begun took its passkey off the list: none that is listed
    // goes with it.
    expect(good('open')).toEqual([
      'lost gone',
      'lost null',
      'replace gone',
      'stray null',
    ])
  })

  test('a new passkey is the one this sheet made', () => {
    const { begun } = preparedFor({ step: 'create' }, 1) as Extract<
      Prepared,
      { step: 'create' }
    >
    const ask: Ask = { step: 'approve', made: madeOf(begun) }
    const held = preparedFor(ask, 1) as Extract<Prepared, { step: 'approve' }>
    expect(isNamed(held, one)).toBe(true)
    const change = { ...held.change, credentialId: 'another one' }
    expect(isNamed({ ...held, change }, one)).toBe(false)
  })
})

describe('a passkey that was made', () => {
  const made = (upTo: 'check' | 'approve') => {
    const s = sheet(one)
    s.go('create')
    s.press('create')
    s.next('create')
    if (upTo === 'check') return s
    s.press('check')
    s.next('check')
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
    late.refused({ kind: 'retry_now', lostStillWorks: false })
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
    // Nothing to do there, and the live read still cannot say how it stands.
    expect(sheet({ ...one, now: closed('outside', 'wait') }).screen.reads).toBe(
      'account'
    )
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
  s.ready()
  s.press('test')
  s.end('test', answered({ kind: 'needs_test' }))
  expect(s.screen).toMatchObject({
    key: 'test',
    note: 'That was not your backup passkey.',
    main: { does: { press: { step: 'test' } } },
  })
})

describe('a later step of a removal that did not go through', () => {
  /** Step 1 of 3 is done, and step 2 was approved here. */
  function second(end: PressEnd = answered(left(2, 3))) {
    const s = sheet(two)
    s.look({ lost: OTHER.id })
    s.looked(step(0, 3))
    s.ready()
    s.press('remove')
    s.server({ now: left(1, 3), passkeys: [HERE] })
    s.end('remove', answered(left(1, 3)))
    s.server({ now: closed() })
    s.look('open')
    s.looked(step(1, 3))
    expect(s.text).not.toContain(NEXT_STEP.again)
    s.ready()
    s.press('remove')
    if (end.end === 'answered') s.server({ now: left(2, 3) })
    s.end('remove', end)
    return s
  }
  /** The account is read, and it asks for this step. */
  const reads = (s: ReturnType<typeof sheet>, doneCount: number) => {
    s.server({ now: closed() })
    s.look('open')
    s.looked(step(doneCount, 3))
    return s.screen
  }

  test('the same step comes back, and says why', () => {
    const screen = reads(second(), 1)
    expect(screen.key).toBe('step-2-of-3-0')
    expect(screen.lines[0]).toBe(NEXT_STEP.again)
  })

  test('no answer came to the approval, and the same step comes back', () => {
    expect(reads(second({ end: 'silent' }), 1).lines[0]).toBe(NEXT_STEP.again)
  })

  test('the next step says nothing of it', () => {
    const s = second()
    expect(reads(s, 2).key).toBe('step-3-of-3-0')
    expect(s.text).not.toContain(NEXT_STEP.again)
  })

  test('the same step of a later removal, begun elsewhere, says nothing of it', () => {
    const s = second(
      answered({ kind: 'done', action: 'remove', onlyStayKeyVerified: false })
    )
    s.server({ now: null })
    s.go('home')
    expect(reads(s, 1).key).toBe('step-2-of-3-0')
    expect(s.text).not.toContain(NEXT_STEP.again)
  })

  test('a prompt that was closed approved nothing', () => {
    const s = second({ end: 'cancelled' })
    expect(s.screen.key).toBe('step-2-of-3-0')
    expect(s.text).not.toContain(NEXT_STEP.again)
  })
})

describe('what a prompt needs is refused', () => {
  /** A backup that was just added here, and not tested yet. */
  function justAdded() {
    const s = sheet(one)
    s.go('create')
    s.ready()
    s.press('create')
    s.next('create')
    s.ready()
    s.press('check')
    s.next('check')
    s.ready()
    s.press('approve')
    s.end('approve', answered({ kind: 'waiting' }))
    s.server({ now: { kind: 'waiting' } })
    s.server({ now: null, passkeys: [HERE, { ...OTHER, tested: false }] })
    return s
  }
  const untested: MyPasskeys = {
    ...one,
    passkeys: [HERE, { ...OTHER, tested: false }],
  }
  /** Every screen whose button opens a prompt. */
  const PROMPTS: Record<string, () => ReturnType<typeof sheet>> = {
    'the first passkey prompt of a backup': () => {
      const s = sheet(one)
      s.go('create')
      return s
    },
    'the first use of the new passkey': () => {
      const s = sheet(one)
      s.go('create')
      s.ready()
      s.press('create')
      s.next('create')
      return s
    },
    'the approval of the new passkey': () => {
      const s = sheet(one)
      s.go('create')
      s.ready()
      s.press('create')
      s.next('create')
      s.ready()
      s.press('check')
      s.next('check')
      return s
    },
    'the test of a backup that was just added': justAdded,
    'the test of a backup': () => {
      const s = sheet(untested)
      s.go('test')
      return s
    },
    'the test before a removal': () => {
      const s = sheet(two)
      s.look({ lost: 'b' })
      s.looked({ kind: 'needs_test' })
      return s
    },
    'the removal of a lost passkey': () => {
      const s = sheet(two)
      s.look({ lost: 'b' })
      s.looked(step(0, 2))
      return s
    },
    'the removal of a passkey added outside Quilltip': () => {
      const s = sheet({ ...one, now: closed('outside') })
      s.look('added')
      s.looked(step(0, 1))
      return s
    },
    'a later step of a removal': () => sheet({ ...one, now: step(1, 3) }),
    'a later step of a removal, once the account was read': () => {
      const s = sheet({ ...one, now: closed() })
      s.look('open')
      s.looked(step(1, 3))
      return s
    },
  }

  test('these are all the screens with a prompt', () => {
    const keys = Object.values(PROMPTS).map((at) => at().screen.key)
    expect(new Set(keys)).toEqual(
      new Set([
        'create',
        'check',
        'approve',
        'added',
        'test',
        'review-2-0',
        'review-1-0',
        'step-2-of-3-0',
      ])
    )
  })

  describe.each(Object.entries(PROMPTS))('%s', (_, at) => {
    test.each([...ALL, null].map((a) => [JSON.stringify(a), a] as const))(
      '%s is said, and nothing waits',
      (_answer, answer) => {
        const s = at()
        const before = { text: s.text, ask: askKey(wantedBy(s.screen)!) }
        expect(s.screen.main?.busy).toBe(true)
        s.refused(answer)
        const ask = wantedBy(s.screen)
        // The same thing is not asked for once more by itself, so a button
        // that still needs it would wait for ever.
        expect(ask && askKey(ask)).not.toBe(before.ask)
        if (!ask) expect(s.screen.main?.busy ?? false).toBe(false)
        expect(s.text).not.toBe(before.text)
        // There is something to press, or the change goes on by itself.
        expect(
          Boolean(s.screen.main || s.screen.back || s.screen.waits) ||
            (answer?.kind === 'unfinished_removal' && answer.mode === 'wait')
        ).toBe(true)
      }
    )
  })

  const later = { context: 'add', lostStillWorks: false } as const

  test('an added backup is still said, with what was refused', () => {
    for (const [answer, says] of [
      [
        { kind: 'retry_later', ...later },
        'It cannot be tested right now. Try again later.',
      ],
      [
        { kind: 'retry_tomorrow', ...later },
        'It cannot be tested right now. Try again tomorrow.',
      ],
      [{ kind: 'busy' }, 'It cannot be tested right now.'],
      [
        { kind: 'cannot_here', reason: 'account_changed' },
        'It cannot be tested right now.',
      ],
      [null, 'It cannot be tested right now.'],
    ] as const) {
      const s = justAdded()
      s.refused(answer)
      expect(s.screen).toMatchObject({
        heading: 'Backup passkey added',
        lines: [says, ONLY_HERE],
        back: { label: 'Later', does: { go: 'home' }, busy: false },
      })
      // "Try again later" has no "Try again" beside it.
      expect(s.screen.main?.label).toBe(
        /later|tomorrow/.test(says) ? undefined : 'Try again'
      )
    }
  })

  test('and it can be tested after that, by a press that asks for it again', () => {
    for (const answer of [{ kind: 'retry_later', ...later }, null] as const) {
      const s = justAdded()
      s.refused(answer)
      if (answer) {
        s.go('home')
        expect(s.screen.main).toMatchObject({
          label: 'Test the backup passkey',
          does: { go: 'test' },
          busy: false,
        })
      } else expect(s.screen.main?.does).toEqual({ go: 'test' })
      s.go('test')
      expect(s.screen).toMatchObject({
        heading: 'Test your backup passkey',
        main: { label: 'Use the backup passkey', busy: true },
      })
      s.ready()
      expect(s.screen.main?.busy).toBe(false)
    }
  })

  test('so is one whose test was pressed and did not go through', () => {
    for (const end of [
      answered({ kind: 'retry_later', ...later }),
      answered(null),
      { end: 'silent' } as const,
    ]) {
      const s = justAdded()
      s.ready()
      s.press('test')
      s.end('test', end)
      expect(s.screen.heading).toBe('Backup passkey added')
      expect(s.text).toContain('It cannot be tested right now.')
    }
  })

  test('an answer to its approval that comes after it is no refusal of the test', () => {
    const s = sheet(one)
    s.go('create')
    s.press('create')
    s.next('create')
    s.press('check')
    s.next('check')
    s.press('approve')
    s.server({ passkeys: [HERE, { ...OTHER, tested: false }] })
    s.end('approve', { end: 'silent' })
    expect(s.screen).toMatchObject({
      key: 'added',
      lines: [ANSWERS.test, ONLY_HERE],
    })
  })

  test('a test that passed after all takes the refusal away', () => {
    const s = justAdded()
    s.ready()
    s.press('test')
    s.end('test', { end: 'silent' })
    s.server({ passkeys: [HERE, OTHER] })
    expect(s.screen.key).toBe('added-tested')
  })

  test('an ended session is said there too, with the way to a new one', () => {
    const s = justAdded()
    s.refused({ kind: 'sign_in_again' })
    expect(s.screen).toMatchObject({
      heading: 'Backup passkey added',
      lines: [ANSWERS.signIn, ONLY_HERE],
      main: { does: { sign: 'out' } },
      // Nothing else stands beside it, as on every screen that has it.
      back: null,
      rows: [],
    })
  })

  test('nobody is sent to sign in with a passkey where none can be used', () => {
    const asked = sheet(one)
    asked.go('create')
    const added = justAdded()
    for (const s of [asked, added]) {
      s.refused({ kind: 'sign_in_again' })
      const screen = s.screenWithoutPasskeys()
      expect(screen.main).toBeNull()
      expect(screen.lines.join(' ')).toContain(
        'This browser cannot use passkeys. Open Quilltip in Safari or Chrome.'
      )
      expect(screen.lines.join(' ')).not.toMatch(/sign (in|out)/i)
    }
  })

  test('a prompt that was closed leaves no refusal behind', () => {
    const s = justAdded()
    s.ready()
    s.press('test')
    s.end('test', { end: 'cancelled' })
    expect(s.screen).toMatchObject({
      key: 'added',
      lines: [ANSWERS.test, ONLY_HERE],
      note: 'Nothing was approved.',
      main: { label: 'Use the backup passkey' },
    })
  })

  test('an account that closed meanwhile says how it stands, not that a backup came', () => {
    const s = justAdded()
    s.refused(UNFINISHED_ALL[0]!)
    expect(s.screen.heading).toBe('Tipping is on hold')
  })

  test('where the account stays closed, it says when to try again', () => {
    for (const [kind, when] of [
      ['retry_later', 'Try again later.'],
      ['retry_tomorrow', 'Try again tomorrow.'],
    ] as const) {
      const s = sheet({ ...one, now: closed() })
      s.look('open')
      s.looked(step(1, 3))
      s.refused({ kind, context: 'lost', lostStillWorks: false })
      expect(s.screen.heading).toBe('Tipping is on hold')
      expect(s.screen.lines.at(-1)).toBe(when)
      expect(s.screen.main).toMatchObject({ label: 'Check again', busy: false })
    }
  })

  test('and says it to nobody who has only to wait, or was told already', () => {
    const cost = { ...closed(), costReason: true } as BackupAnswer
    for (const [now, times] of [
      [closed('removal', 'wait'), 0],
      [cost, 1],
    ] as const) {
      const s = sheet({ ...one, now })
      s.look('open')
      s.looked({ kind: 'retry_later', context: 'lost', lostStillWorks: false })
      expect(s.screen.heading).toBe('Tipping is on hold')
      expect(s.text.match(/Try again/g) ?? []).toHaveLength(times)
    }
  })

  test('what ends an answer ends the word of its prompt with it', () => {
    const told: Flow = { ...FLOW_START, said: { kind: 'busy' }, about: 'test' }
    const made = madeOf(
      (preparedFor({ step: 'create' }, 1) as Prepared & { step: 'create' })
        .begun
    )
    for (const [flow, event] of [
      [told, { type: 'read', passkeys: one }],
      [told, { type: 'go', to: 'home', passkeys: one }],
      [told, { type: 'look', at: 'added' }],
      [
        { ...told, busy: 'look' },
        { type: 'looked', answer: 'none' },
      ],
      [
        told,
        {
          type: 'ready',
          step: 'test',
          result: { held: preparedFor({ step: 'test' }, 1), step: step(1, 3) },
        },
      ],
      [
        { ...told, busy: 'create' },
        { type: 'end', step: 'create', result: { end: 'next', made } },
      ],
    ] satisfies [Flow, FlowEvent][])
      expect(flowNext(flow, event).about, event.type).toBeNull()
  })

  test('each refusal is a screen of its own, so a press on its way to the last one is held', () => {
    const first = justAdded()
    const keys = new Set([first.screen.key])
    for (const kind of ['retry_later', 'sign_in_again'] as const) {
      const s = justAdded()
      s.refused(kind === 'sign_in_again' ? { kind } : { kind, ...later })
      keys.add(s.screen.key)
    }
    expect(keys.size).toBe(3)
  })
})
