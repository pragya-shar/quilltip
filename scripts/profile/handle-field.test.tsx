// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { useHandleField } from '@/hooks/profile/useHandleField'

const { query, mutate } = vi.hoisted(() => ({
  query: vi.fn(),
  mutate: vi.fn(),
}))
vi.mock('convex/react', () => ({
  useQuery_experimental: (options: { query: unknown; args: unknown }) => {
    query(options.query, options.args)
    return { status: 'pending' }
  },
  useMutation: () => mutate,
}))

test('an untouched padded legacy handle stays current while edited invalid handles are checked', () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  const root = createRoot(container)
  const legacy = ' ' + 'x'.repeat(31) + ' '
  let field: ReturnType<typeof useHandleField> | undefined

  function Form() {
    field = useHandleField(legacy)
    return null
  }

  try {
    act(() => root.render(<Form />))
    expect(field?.value).toBe(legacy)
    expect(field?.check.kind).toBe('current')
    expect(field?.canSave).toBe(false)
    expect(query).toHaveBeenLastCalledWith(expect.anything(), 'skip')
    expect(mutate).not.toHaveBeenCalled()

    act(() => field?.setValue(legacy + '_'))
    expect(field?.check.kind).toBe('invalid')
  } finally {
    act(() => root.unmount())
  }
})
