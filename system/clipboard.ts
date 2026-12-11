/**
 * Copies text to the clipboard. Call it from a press: browsers allow a copy
 * only during the user's own gesture.
 *
 * It tries the Clipboard API first, then a selected, off-screen text area
 * with `execCommand('copy')`, which old browsers and some private windows
 * still allow. It returns false when neither copied, so the caller can show
 * the text for a copy by hand.
 * `canUseSelection` lets a caller drop the fallback when its attempt ends.
 */
export async function copyText(
  text: string,
  canUseSelection?: () => boolean
): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Refused (no permission, not focused): try the selection below.
  }
  return (canUseSelection?.() ?? true) && copyBySelection(text)
}

function copyBySelection(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.setAttribute('aria-hidden', 'true')
  area.tabIndex = -1
  // Off screen, at 16 px so iOS does not zoom, and fixed so nothing scrolls.
  area.style.cssText =
    'position:fixed;inset-block-start:0;inset-inline-start:-9999px;font-size:16px;opacity:0'
  const active =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  const parent =
    active?.closest('dialog[open]') ??
    Array.from(document.querySelectorAll('dialog:modal')).at(-1) ??
    document.body
  parent.append(area)
  let copied = false
  try {
    area.focus({ preventScroll: true })
    area.select()
    area.setSelectionRange(0, text.length)
    copied =
      document.activeElement === area &&
      area.selectionStart === 0 &&
      area.selectionEnd === text.length &&
      text.length > 0 &&
      document.execCommand('copy')
  } catch {
    copied = false
  } finally {
    area.remove()
    active?.focus({ preventScroll: true })
  }
  return copied
}
