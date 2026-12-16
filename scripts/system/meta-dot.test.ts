import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { MetaDot } from '@/system/components/MetaDot'

test('the words read aloud for the dot are no text of the page, so a copy leaves them out', () => {
  const html = renderToStaticMarkup(createElement(MetaDot))
  expect(html.replace(/<[^>]*>/g, '')).toBe(' · ')
  expect(html).toContain('data-said=", "')
  expect(
    renderToStaticMarkup(createElement(MetaDot, { said: ', published ' }))
  ).toContain('data-said=", published "')
})
