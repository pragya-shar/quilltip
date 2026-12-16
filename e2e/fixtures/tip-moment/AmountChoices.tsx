import { AMOUNTS, type Dollars } from './model'

/** $1, $2 or $5: all in view, one tap, no tray and no field. Choosing never
 * sends. Arrow keys move, as in any radio group. */
export function AmountChoices({
  value,
  disabled,
  onChange,
}: {
  value: Dollars
  disabled?: boolean
  onChange: (dollars: Dollars) => void
}) {
  return (
    <fieldset
      className="tm-amounts"
      disabled={disabled}
      data-at={AMOUNTS.indexOf(value)}
    >
      <legend className="qt-visually-hidden">Amount</legend>
      <span className="tm-amounts__thumb" aria-hidden="true" />
      {AMOUNTS.map((dollars) => (
        <label key={dollars}>
          <input
            type="radio"
            name="amount"
            className="qt-visually-hidden"
            checked={value === dollars}
            onChange={() => onChange(dollars)}
          />
          <span aria-hidden="true">${dollars}</span>
          <span className="qt-visually-hidden">
            {dollars === 1 ? '1 dollar' : `${dollars} dollars`}
          </span>
        </label>
      ))}
    </fieldset>
  )
}
