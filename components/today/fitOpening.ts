/**
 * Fitting the opening to a phone too short for the whole of it: one level
 * at a time (`data-today-fit` on <html>, 1 to 3), until Read more clears
 * the bar. The space to keep clear is the opening's `scroll-margin-bottom`
 * (today.css), 0 where there is no bar. The same rule twice: the inline
 * script runs it before the first paint of a full load, and `OpeningFit`
 * runs it when the opening arrives from inside the app.
 */

/** Where the inline script records the opening it fitted. */
export const FITTED = '__qtTodayFitted'

/** The inline script: fits, and records the opening it fitted. */
export const FIT_SCRIPT = `try{var d=document,o=d.currentScript.parentNode,m=parseFloat(getComputedStyle(o).scrollMarginBottom),k=0,b=function(){var y=0;o.querySelectorAll('.qt-today__onward').forEach(function(e){var x=e.getBoundingClientRect();if(x.height)y=x.bottom});return y+scrollY};while(m&&k<3&&b()>innerHeight-m)d.documentElement.setAttribute('data-today-fit',++k);(window.${FITTED}=window.${FITTED}||new WeakSet).add(o)}catch(e){}`

/** The same rule, after clearing a level left by an earlier visit. */
export function fitOpening(article: Element) {
  const root = document.documentElement
  root.removeAttribute('data-today-fit')
  const clear = parseFloat(getComputedStyle(article).scrollMarginBottom) || 0
  if (!clear) return
  const bottom = () => {
    let y = 0
    article.querySelectorAll('.qt-today__onward').forEach((onward) => {
      const box = onward.getBoundingClientRect()
      if (box.height) y = box.bottom
    })
    return y + scrollY
  }
  for (let level = 0; level < 3 && bottom() > innerHeight - clear; )
    root.setAttribute('data-today-fit', String(++level))
}
