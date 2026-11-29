/**
 * Words that hold their room unseen, on the pulse colour: the tab section's
 * placeholder draws its own parts this way (#701).
 */
export function Unseen({ children }: { children: React.ReactNode }) {
  return (
    <span className="tip-tab-unseen">
      <span>{children}</span>
    </span>
  )
}
