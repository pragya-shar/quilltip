# Share card fonts

The image route reads local WOFF files. The article uses the WOFF2 faces in the
parent directory. The build and image route do not download these fonts.

The card uses static instances of the article's roman Literata Latin and Latin
Extended (`wght=400 opsz=32`). See [Literata's license](../literata-LICENSE.txt).

The card also uses two outline faces from Google Fonts:

| Face                 | Source commit                                                                                                    | Source TTF SHA-256                                                 | Committed WOFF SHA-256                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Noto Sans Devanagari | [2bc5d431](https://github.com/google/fonts/tree/2bc5d431b584d89e646214bf6cfa75494e76ceea/ofl/notosansdevanagari) | `14ec4af41f27482216d1c2229f417ff9b1425e1babb014e57d1d40d03229853e` | `ccc331b3e402749749af7fc21733b7e91a1a1064d51a564714c097dc24d56366` |
| Noto Emoji           | [b979dba4](https://github.com/google/fonts/tree/b979dba422e445492b0eb9951ac52ee0b4d648c3/ofl/notoemoji)          | `de6c18832938afc99caf132b39d6a30a19bac7f2e812e28db2535b4608d27551` | `701ed0b1771a431afc6f018fc073710a2a4c21c3f69333a8eedc3910d0c88004` |

Noto Sans Devanagari uses regular weight, standard width, and the Devanagari and
Devanagari Extended blocks plus the join controls. The full regular Noto Emoji
outline face is 579,716 bytes, with 1,489 encoded code points and 1,891 glyphs.
Its layout tables retain linked sequences, including flags, modifier sequences,
and joined emoji that the face supports. Subsetting with the code points from
the 3,963 fully qualified entries in Unicode Emoji 18.0, while preserving all
layout features, produced 566,204 bytes. The full face retains its coverage for
an extra 13,512 bytes.

## Rebuild

Run these commands from the repository root. The pinned source downloads and
Python tooling are only for preparing the checked-in assets.

```sh
card_sources=$(mktemp -d)
curl -fsSL 'https://raw.githubusercontent.com/google/fonts/2bc5d431b584d89e646214bf6cfa75494e76ceea/ofl/notosansdevanagari/NotoSansDevanagari%5Bwdth%2Cwght%5D.ttf' -o "$card_sources/NotoSansDevanagari.ttf"
curl -fsSL 'https://raw.githubusercontent.com/google/fonts/b979dba422e445492b0eb9951ac52ee0b4d648c3/ofl/notoemoji/NotoEmoji%5Bwght%5D.ttf' -o "$card_sources/NotoEmoji.ttf"
python3 -m venv "$card_sources/venv"
"$card_sources/venv/bin/pip" install fonttools==4.60.2 brotli==1.2.1
"$card_sources/venv/bin/python" - "$card_sources" <<'PY'
import json
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

sources = Path(sys.argv[1])
target = Path("system/fonts/cards")
parent = target.parent
devanagari = (*range(0x900, 0x980), *range(0xA8E0, 0xA900), 0x200C, 0x200D)
faces = [
    ("literata", parent / "literata-latin-normal.woff2", {"wght": 400, "opsz": 32}, None),
    ("literata-extended", parent / "literata-latin-ext-normal.woff2", {"wght": 400, "opsz": 32}, None),
    ("noto-devanagari", sources / "NotoSansDevanagari.ttf", {"wght": 400, "wdth": 100}, devanagari),
    ("noto-emoji", sources / "NotoEmoji.ttf", {"wght": 400}, None),
]

widths = {}
for face, (name, source, axes, coverage) in enumerate(faces):
    font = instantiateVariableFont(TTFont(source, recalcTimestamp=False), axes, static=True)
    if coverage:
        options = subset.Options()
        options.layout_features = ["*"]
        subsetter = subset.Subsetter(options=options)
        subsetter.populate(unicodes=coverage)
        subsetter.subset(font)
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
