# Share card fonts

The image route reads local WOFF files. The article uses the WOFF2 faces in the
parent directory. The build and image route do not download these fonts.

The card uses static instances of the article's roman Literata Latin and Latin
Extended (`wght=400 opsz=32`). See [Literata's license](../literata-LICENSE.txt).

| Face                    | Source WOFF2                                                            | Source SHA-256                                                     | Committed WOFF SHA-256                                             |
| ----------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Literata Latin          | [`literata-latin-normal.woff2`](../literata-latin-normal.woff2)         | `cf4a0e5a249aa70ed527d0c7e760244d78cc5b3882da19a555071ad0c25c771e` | `f8646b459139571eb18da01413372ef2f94476a51b4ca5e5081c90f320bb1d12` |
| Literata Latin Extended | [`literata-latin-ext-normal.woff2`](../literata-latin-ext-normal.woff2) | `2ad90b358b2f1b3e8a3d4b14856454efd8241a34eead5c0cc83d1527a9ed0e6f` | `4e90dcc40170b94c9eff807b58cced39e8a8c6e5331e596fa9f00b954df5010f` |

The card also uses [Noto Emoji](NotoEmoji-OFL.txt) from Google Fonts:

| Face       | Source commit                                                                                           | Source TTF SHA-256                                                 | Committed WOFF SHA-256                                             |
| ---------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Noto Emoji | [b979dba4](https://github.com/google/fonts/tree/b979dba422e445492b0eb9951ac52ee0b4d648c3/ofl/notoemoji) | `de6c18832938afc99caf132b39d6a30a19bac7f2e812e28db2535b4608d27551` | `701ed0b1771a431afc6f018fc073710a2a4c21c3f69333a8eedc3910d0c88004` |

The full regular Noto Emoji outline face is 579,716 bytes, with 1,489 encoded
code points and 1,891 glyphs. Its layout tables include flags, modifier
sequences and joined emoji. The card renderer draws individual emoji and falls
back to the title or wordmark for fields containing those sequences. Subsetting with the code points from
the 3,963 fully qualified entries in Unicode Emoji 18.0, while preserving all
layout features, produced 566,204 bytes. The full face retains its coverage for
an extra 13,512 bytes.

## Rebuild

Run these commands from the repository root. The pinned source downloads and
Python tooling are only for preparing the checked-in assets.

```sh
card_sources=$(mktemp -d)
curl -fsSL 'https://raw.githubusercontent.com/google/fonts/b979dba422e445492b0eb9951ac52ee0b4d648c3/ofl/notoemoji/NotoEmoji%5Bwght%5D.ttf' -o "$card_sources/NotoEmoji.ttf"
python3 -m venv "$card_sources/venv"
"$card_sources/venv/bin/pip" install fonttools==4.60.2 brotli==1.2.1
"$card_sources/venv/bin/python" - "$card_sources" <<'PY'
import json
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

sources = Path(sys.argv[1])
target = Path("system/fonts/cards")
parent = target.parent
faces = [
    ("literata", parent / "literata-latin-normal.woff2", {"wght": 400, "opsz": 32}),
    ("literata-extended", parent / "literata-latin-ext-normal.woff2", {"wght": 400, "opsz": 32}),
    ("noto-emoji", sources / "NotoEmoji.ttf", {"wght": 400}),
]

widths = {}
for face, (name, source, axes) in enumerate(faces):
    font = instantiateVariableFont(TTFont(source, recalcTimestamp=False), axes, static=True)
    font.flavor = "woff"
    font.save(target / f"{name}.woff")
    em = font["head"].unitsPerEm
    for code, glyph in font.getBestCmap().items():
        advance = round(1000 * font["hmtx"][glyph][0] / em)
        entry = widths.setdefault(chr(code), [advance, 0])
        entry[1] |= 1 << face

(target / "advances.json").write_text(json.dumps(widths, ensure_ascii=False) + "\n")
PY
bunx prettier --write system/fonts/cards/advances.json
```

`advances.json` records each code point's first available horizontal advance
in thousandths of an em and a bit mask of the faces that cover it. The renderer
uses those faces in the same order, so a grapheme is only drawn when its first
applicable face covers the full grapheme.
