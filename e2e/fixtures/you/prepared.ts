/**
 * What the server prepares for a prompt, with the names the passkeys sheet
 * reads and none of the keys and entries a real prompt signs.
 */
import type {
  Ask,
  Begun,
  Made,
  Prepared,
} from '../../../components/you/passkeys/prepared'

let count = 0
const id = (of: string) => `${of}-${++count}`

/** A device made the passkey that was begun. */
export const madeOf = (begun: Begun): Made => ({
  step: 'check',
  begun,
  passkey: {
    credentialId: `passkey of ${begun.enrollmentId}`,
  } as Made['passkey'],
})

/** `gone`: the passkey of the open removal, which left the list. */
export function preparedFor(
  ask: Ask,
  until: number,
  open: 'lost' | 'stray' = 'lost'
): Prepared {
  const thing = () => {
    switch (ask.step) {
      case 'create':
        return { begun: { enrollmentId: id('enrollment'), at: Date.now() } }
      case 'test':
        return { asked: { token: id('test') } }
      case 'check':
        return {}
      case 'approve':
        return {
          change: {
            opId: id('add'),
            credentialId: ask.made.passkey.credentialId,
          },
        }
      case 'remove':
        return {
          change: {
            opId: id('remove'),
            names:
              ask.of === 'open'
                ? { reason: open, passkeyId: open === 'lost' ? 'gone' : null }
                : ask.of === 'added'
                  ? { reason: 'stray', passkeyId: null }
                  : { reason: 'lost', passkeyId: ask.of.lost },
          },
        }
    }
  }
  return { ...ask, ...thing(), until } as unknown as Prepared
}
