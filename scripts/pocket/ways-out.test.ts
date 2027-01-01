import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * As a sheet comes back from a sign-in check, its buttons take no press for a
 * second, except those marked `data-leaves` (shell/sheets/usePressesOnReturn).
 * So the mark may stand only on a button that leaves its step or its sheet. A
 * button that sends, signs, asks a wallet or prepares a request never has it.
 *
 * This file reads the buttons as they are written. `onCancel` (HeldProblem) and
 * `onNotNow` (ReviewStep) come from what draws them, and nothing here reads
 * that: whoever passes one passes a handler that only leaves.
 */
const ROOT = join(import.meta.dirname, '../..')
const MONEY = 'components/pocket/money'

type Found = { file: string; tag: string; label: string }

/** Each `<Button …>label</Button>` of a file, its label as it stands there. */
function buttonsOf(file: string): Found[] {
  const text = readFileSync(join(ROOT, file), 'utf8')
  return text
    .split(/(?=<(?:Ask)?Button\b)/)
    .slice(1)
    .map((part) => {
      const all = part.slice(0, part.search(/<\/(?:Ask)?Button>/))
      // The tag ends at the first `>` that is no arrow and in no braces.
      let depth = 0
      let end = 0
      for (; end < all.length; end++) {
        if (all[end] === '{') depth++
        else if (all[end] === '}') depth--
        else if (all[end] === '>' && depth === 0) break
      }
      return {
        file,
        tag: all.slice(0, end).replace(/\s+/g, ' ').trim(),
        label: all
          .slice(end + 1)
          .replace(/\s+/g, ' ')
          .trim(),
      }
    })
}

const files = (folder: string): string[] =>
  readdirSync(join(ROOT, folder), { recursive: true })
    .map(String)
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => `${folder}/${name}`)
const all = ['components', 'shell', 'system'].flatMap((folder) =>
  files(folder).flatMap(buttonsOf)
)
const marked = all.filter(({ tag }) => tag.includes('data-leaves'))

/**
 * What such a button may do. Its lines are read as one, so nothing shows where
 * a comment ends: a comment here has words only, and no call, no assignment.
 * `cancelled` takes names only, for the same reason.
 */
const LEAVES =
  /^(?:close|onCancel|onNotNow|choseNotTo|leaveLink|cancelled\([\w .,:?{}]*\)|(?:\/\/ [\w ;.]* )?attempt\.current\+\+ (?:choseNotTo\(\)|setStep\(\{ at: 'start', note: WALLET_WORDS\.nothingLinked \}\)) ?\}?)$/

describe('a button that takes a press as its sheet comes back', () => {
  it('is one of these, and each only leaves', () => {
    const lists: Record<string, string[]> = {}
    for (const { file, label } of marked) (lists[file] ??= []).push(label)
    expect(lists).toEqual({
      [`${MONEY}/AddMoneyFlow.tsx`]: ['Cancel', 'Cancel', 'Cancel'],
      [`${MONEY}/BalanceWithdrawFlow.tsx`]: [
        'Not now',
        'Not now',
        'Cancel',
        'Cancel',
      ],
      [`${MONEY}/ClaimFlow.tsx`]: ['Not now', 'Cancel', 'Cancel'],
      [`${MONEY}/EarningsWalletFlow.tsx`]: ['Cancel', 'Not now', 'Cancel'],
      [`${MONEY}/HeldProblem.tsx`]: ['Cancel'],
      [`${MONEY}/QuickTipsFlow.tsx`]: ['Not now', 'Cancel', 'Cancel'],
      [`${MONEY}/ReviewStep.tsx`]: ['Keep the withdrawal', 'Not now'],
      [`${MONEY}/StartWithdrawalFlow.tsx`]: ['Not now', 'Cancel', 'Cancel'],
      // This "Done" stands beside "Confirm in wallet": the way out of it.
      [`${MONEY}/TurnOffFlow.tsx`]: ['Not now', 'Not now', 'Done', 'Cancel'],
    })
  })

  it('does one of these things and no other', () => {
    const does = marked.map(({ tag }) =>
      /onClick=\{(?:\(\) => )?\{?\s*(.*)\}$/.exec(tag)?.[1]?.trim()
    )
    for (const what of does) expect(what).toMatch(LEAVES)
    expect(does).toHaveLength(26)
  })

  it.each([
    '// This request ends; the sheet does not. sign(x) attempt.current++ choseNotTo() }',
    '// This request ends; the sheet does not. x = y attempt.current++ choseNotTo() }',
    'attempt.current++ choseNotTo() sign(x) }',
    'cancelled(x) ?? sign(y)',
    'cancelled(sign(x))',
    'cancelled(sign`x`)',
    'cancelled(x++)',
    'cancelled(x = y)',
  ])('and this would not be one of them: %s', (what) => {
    expect(what).not.toMatch(LEAVES)
  })

  it('is never the one that asks the wallet', () => {
    expect(marked.filter(({ tag }) => tag.startsWith('<Ask'))).toEqual([])
  })

  it('every "Not now" and "Cancel" of the money sheets is one', () => {
    const others = all.filter(
      ({ file, label, tag }) =>
        file.startsWith(MONEY) &&
        /^(?:Not now|Cancel|Keep the withdrawal)$/.test(label) &&
        !tag.includes('data-leaves')
    )
    expect(others).toEqual([])
  })
})
