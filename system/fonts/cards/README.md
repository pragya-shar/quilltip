# Share card fonts

The PNG renderer loads these fonts from disk. The article still uses the WOFF2
faces in the parent directory.

- The two Literata WOFFs are static instances of the article's roman Latin and
  Latin Extended files (`wght=400 opsz=32`). See [Literata's license](../literata-LICENSE.txt).
- Noto Sans Devanagari is the standard-width regular instance of the
  [Google Fonts source](https://github.com/google/fonts/tree/main/ofl/notosansdevanagari),
  subset to Devanagari, its extended block and the join controls.
- Noto Emoji is the regular instance of the monochrome outline face from
  [Google Fonts](https://github.com/google/fonts/tree/main/ofl/notoemoji).
  It gives emoji the same ink color as other characters in the line.

The files use WOFF because the image renderer accepts WOFF and cannot read
WOFF2. The word-wrap widths in `advances.json` come from these instances'
`cmap` and `hmtx` tables, in thousandths of an em, using the same face order
as the renderer. When replacing a font, regenerate the widths by keeping
the first face's advance for each code point.
