import type { FormHTMLAttributes } from 'react'

// next/form for the search fixture: a plain GET form (a full page load),
// which is what next/form renders with no script.
export default function FixtureForm(
  props: FormHTMLAttributes<HTMLFormElement> & { action: string }
) {
  return <form method="get" {...props} />
}
