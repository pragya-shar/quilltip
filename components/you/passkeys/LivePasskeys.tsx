import { PasskeysBody } from './PasskeysBody'
import { useLivePasskeys } from './useLivePasskeys'

/** The signed-in person's own passkeys. */
export function LivePasskeys() {
  return <PasskeysBody source={useLivePasskeys()} />
}
