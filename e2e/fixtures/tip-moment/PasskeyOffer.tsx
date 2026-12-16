import { useState } from 'react'
import { Icon } from '../../../system/components/Icon'
import { Spinner } from '../../../system/components/Spinner'
import { DoneIcon, FingerprintIcon } from '../../../system/icons'

/** After the receipt, never before it: a passkey saves this tip. The system
 * prompt is a stand-in (a short wait). */
export function PasskeyOffer() {
  const [step, setStep] = useState<'offer' | 'waiting' | 'saved'>('offer')
  if (step === 'saved')
    return (
      <p className="tm-save" role="status">
        <Icon icon={DoneIcon} size={20} />
        <span>
          <strong>Saved to your Shelf</strong>
          <span>This phone signs you in next time.</span>
        </span>
      </p>
    )
  return (
    <button
      type="button"
      className="tm-save"
      aria-busy={step === 'waiting'}
      onClick={() => {
        if (step === 'waiting') return
        setStep('waiting')
        setTimeout(() => setStep('saved'), 1400)
      }}
    >
      {step === 'waiting' ? (
        <Spinner />
      ) : (
        <Icon icon={FingerprintIcon} size={20} />
      )}
      <span>
        <strong>
          {step === 'waiting'
            ? 'Waiting for your passkey'
            : 'Save with a passkey'}
        </strong>
        <span>Makes your account. No email, no password.</span>
      </span>
    </button>
  )
}
