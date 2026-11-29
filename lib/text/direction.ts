/**
 * Letters of the right-to-left scripts in Unicode, by script property (no
 * raw characters in the pattern).
 */
const RTL_LETTER =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\p{Script=Yezidi}\p{Script=Mende_Kikakui}\p{Script=Imperial_Aramaic}\p{Script=Old_South_Arabian}\p{Script=Old_North_Arabian}\p{Script=Avestan}\p{Script=Inscriptional_Pahlavi}\p{Script=Inscriptional_Parthian}\p{Script=Psalter_Pahlavi}\p{Script=Manichaean}\p{Script=Nabataean}\p{Script=Palmyrene}\p{Script=Hatran}\p{Script=Phoenician}\p{Script=Lydian}\p{Script=Kharoshthi}\p{Script=Old_Hungarian}\p{Script=Old_Sogdian}\p{Script=Sogdian}\p{Script=Elymaic}\p{Script=Chorasmian}\p{Script=Old_Uyghur}\p{Script=Cypriot}]/u
const LETTER = /\p{L}/u
/** Strong right-to-left marks: RIGHT-TO-LEFT MARK, ARABIC LETTER MARK. */
const RTL_MARK = new Set(['‏', '؜'])
/** The strong left-to-right mark. */
const LTR_MARK = '‎'

/**
 * The direction `dir="auto"` gives a piece of stored text: that of its first
 * strong character (a letter, or a direction mark). Set as the attribute
 * itself, so a stylesheet can select right-to-left text: WebKit does not
 * match `:dir()` on every element, and lays out a clamped
 * `display: -webkit-box` box left to right whatever its direction.
 */
export function directionOf(text: string): 'rtl' | 'auto' {
  for (const ch of text) {
    if (RTL_MARK.has(ch)) return 'rtl'
    if (ch === LTR_MARK) return 'auto'
    if (LETTER.test(ch)) return RTL_LETTER.test(ch) ? 'rtl' : 'auto'
  }
  return 'auto'
}
