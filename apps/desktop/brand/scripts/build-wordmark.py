#!/usr/bin/env python3
"""Regenerate loadkit-wordmark.svg and loadkit-lockup.svg from Chakra Petch.

The committed SVGs are already outlined, so you only need this if the wordmark text,
weight, or tracking changes. Requires `fonttools` and `brotli`:

    python3 -m venv .venv && .venv/bin/pip install fonttools brotli
    .venv/bin/python apps/loadkit-desktop/brand/scripts/build-wordmark.py

Chakra Petch is OFL-licensed; converting glyphs to outlines for a logo is permitted.
The font is not vendored - it comes from loadkit-site's next/font build output, which
is gitignored. On a fresh checkout run `pnpm --filter @novalite/loadkit-site build`
first, or pass a path to any Chakra Petch Bold .woff2/.ttf as the first argument.
"""
import glob
import re
import sys
from pathlib import Path

from fontTools.misc.transform import Transform
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

TEXT = "Loadkit"
TRACKING = 8  # extra letter-spacing, font units

BRAND = Path(__file__).resolve().parent.parent
REPO = BRAND.parents[2]
MEDIA = REPO / "apps/loadkit-site/.next/static/media"

# Mark geometry, kept in sync with loadkit-mark.svg by hand. MARK_INK_* is the
# stroked bounding box (paths inset 8.5 by half the 17-unit stroke), not the viewBox -
# optical alignment needs the ink, not the canvas.
MARK = (
    '<path d="M 44.9 164 L 44.9 68 L 128 20 L 211.1 68 L 211.1 164 L 128 212 Z" fill="none" '
    'stroke="currentColor" stroke-width="17" stroke-linejoin="round"/>'
    '<polygon points="92,61 120,61 120,141 166,141 166,171 92,171" fill="currentColor" '
    'stroke="currentColor" stroke-width="8" stroke-linejoin="round"/>'
)
MARK_INK_W, MARK_INK_H, MARK_CX, MARK_CY = 183.2, 209.0, 128.0, 116.0

HEAD = """<!-- {desc}
     "{text}" set in Chakra Petch Bold and converted to outlines, so the logo does not
     depend on the font being installed or loaded. Chakra Petch is OFL-licensed;
     outlining glyphs into a logo is permitted by that licence.
     Regenerate: apps/loadkit-desktop/brand/scripts/build-wordmark.py -->
"""


def find_font() -> Path:
    if len(sys.argv) > 1:
        return Path(sys.argv[1])
    # next/font emits SEVERAL hashed files per weight, one per unicode subset - the
    # Thai and Vietnamese subsets carry no Latin at all. Rather than parse the CSS
    # unicode-range shorthand, take every weight-700 candidate and keep the first
    # that actually has the glyphs we need.
    candidates = []
    for css in glob.glob(str(REPO / "apps/loadkit-site/.next/static/**/*.css"), recursive=True):
        text = Path(css).read_text(errors="ignore")
        for block in re.findall(r"@font-face\{[^}]*\}", text):
            if "Chakra Petch" in block and "font-weight:700" in block:
                m = re.search(r"url\([^)]*?/([^/)]+\.woff2)\)", block)
                if m and (MEDIA / m.group(1)).exists():
                    candidates.append(MEDIA / m.group(1))
    for path in candidates:
        cmap = TTFont(path).getBestCmap()
        if all(ord(c) in cmap for c in TEXT):
            return path
    sys.exit(
        f"No Chakra Petch Bold subset covering {TEXT!r} found ({len(candidates)} candidates). "
        "Run `pnpm --filter @novalite/loadkit-site build` first, or pass a font path as the "
        "first argument."
    )


def outline(font_path: Path):
    font = TTFont(font_path)
    glyphs, cmap = font.getGlyphSet(), font.getBestCmap()
    missing = [c for c in TEXT if ord(c) not in cmap]
    if missing:
        sys.exit(f"Font subset is missing glyphs for {missing!r} - use a fuller Chakra Petch build.")

    parts, x = [], 0
    x0 = y0 = float("inf")
    x1 = y1 = float("-inf")
    for ch in TEXT:
        glyph = glyphs[cmap[ord(ch)]]
        pen = SVGPathPen(glyphs)
        glyph.draw(TransformPen(pen, Transform().translate(x, 0)))
        if commands := pen.getCommands():
            parts.append(commands)
        bounds = BoundsPen(glyphs)
        glyph.draw(bounds)
        if bounds.bounds:
            gx0, gy0, gx1, gy1 = bounds.bounds
            x0, y0 = min(x0, gx0 + x), min(y0, gy0)
            x1, y1 = max(x1, gx1 + x), max(y1, gy1)
        x += glyph.width + TRACKING

    # Fonts are y-up, SVG is y-down: flip, and shift so the ink starts at the origin.
    inner = f'<g transform="translate({-x0:.1f} {y1:.1f}) scale(1 -1)"><path d="{" ".join(parts)}"/></g>'
    return inner, x1 - x0, y1 - y0


def main() -> None:
    font_path = find_font()
    inner, ink_w, ink_h = outline(font_path)
    scale = 100.0 / ink_h  # normalise every output to 100 units of ink height
    word_w = ink_w * scale

    (BRAND / "loadkit-wordmark.svg").write_text(
        HEAD.format(desc="Loadkit wordmark - currentColor, tints per theme.", text=TEXT)
        + f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {word_w:.1f} 100" '
          f'width="{word_w:.1f}" height="100" fill="currentColor" role="img" aria-label="{TEXT}">\n'
          f'  <g transform="scale({scale:.6f})">{inner}</g>\n</svg>\n'
    )

    mark_h = 155.0  # 1.55x the wordmark ink height - optically matched, not measured
    mark_scale = mark_h / MARK_INK_H
    mark_w = MARK_INK_W * mark_scale
    gap = mark_w * 0.34
    total_w = mark_w + gap + word_w

    (BRAND / "loadkit-lockup.svg").write_text(
        HEAD.format(desc="Loadkit horizontal lockup - mark + wordmark.", text=TEXT)
        + f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total_w:.1f} {mark_h:.1f}" '
          f'width="{total_w:.1f}" height="{mark_h:.1f}" fill="none" role="img" aria-label="{TEXT}">\n'
          f'  <g transform="translate({mark_w / 2:.1f} {mark_h / 2:.1f}) scale({mark_scale:.6f}) '
          f'translate({-MARK_CX} {-MARK_CY})">{MARK}</g>\n'
          f'  <g fill="currentColor" transform="translate({mark_w + gap:.1f} {(mark_h - 100) / 2:.1f}) '
          f'scale({scale:.6f})">{inner}</g>\n</svg>\n'
    )

    print(f"font     {font_path.name}")
    print(f"wordmark {word_w:.1f} x 100")
    print(f"lockup   {total_w:.1f} x {mark_h:.1f}")


if __name__ == "__main__":
    main()
