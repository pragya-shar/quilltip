export type Setup = {
  payer: 'guest' | 'wallet' | 'balance'
  outcome: 'sent' | 'slow' | 'fail'
  theme: 'light' | 'dark'
  speed: '1' | '0.5' | '0.25'
}
const CHOICES = {
  payer: ['guest', 'wallet', 'balance'],
  outcome: ['sent', 'slow', 'fail'],
  theme: ['light', 'dark'],
  speed: ['1', '0.5', '0.25'],
} as const

/** Who pays, what happens and how fast: the harness's controls. */
export function Panel({
  setup,
  onChange,
}: {
  setup: Setup
  onChange: (key: keyof Setup, value: string) => void
}) {
  return (
    <details className="tm-panel">
      <summary>Set up</summary>
      {(Object.keys(CHOICES) as (keyof Setup)[]).map((key) => (
        <label key={key}>
          {key}
          <select
            value={setup[key]}
            onChange={(event) => onChange(key, event.target.value)}
          >
            {CHOICES[key].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
      ))}
    </details>
  )
}
