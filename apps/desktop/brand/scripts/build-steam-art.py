#!/usr/bin/env python3
"""Generate Loadkit's own Steam library artwork from the brand SVGs.

    python3 apps/loadkit-desktop/brand/scripts/build-steam-art.py

Requires rsvg-convert (brew install librsvg). Writes PNG for every slot -
pushArtwork re-encodes to JPEG where Steam wants it, so a JPEG source here
would be encoded twice.

Two content rules that are not obvious:
  - The hero carries NO wordmark. Steam composites the logo slot on top of the
    hero on the library page, so a baked-in wordmark collides with it.
  - The icon uses the SMALL mark. Steam draws it at roughly 16-32px in list
    views, where the hexagon ring fills in. Same rule as brand/README.md.
"""
import subprocess

from _brand import GROUND, LIME, MARK, MARK_CX, MARK_CY, MARK_INK_W, svg_parts
from pathlib import Path

BRAND = Path(__file__).resolve().parent.parent
OUT = BRAND.parent / "src/renderer/steamart"


def defs(radius, cy, opacity, blur):
    return f"""<defs>
    <radialGradient id="bl" cx="50%" cy="{cy}" r="{radius}">
      <stop offset="0%" stop-color="{LIME}" stop-opacity="{opacity}"/>
      <stop offset="100%" stop-color="{LIME}" stop-opacity="0"/>
    </radialGradient>
    <filter id="gl" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="{blur}" result="b"/>
      <feColorMatrix in="b" type="matrix"
        values="0 0 0 0 0.776  0 0 0 0 1  0 0 0 0 0.227  0 0 0 0.5 0"/>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>"""


def page(w, h, body, d, ground=True):
    bg = (
        f'<rect width="{w}" height="{h}" fill="{GROUND}"/>'
        f'<rect width="{w}" height="{h}" fill="url(#bl)"/>'
    ) if ground else ""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" '
        f'width="{w}" height="{h}" fill="none">{d}{bg}{body}</svg>'
    )


def main():
    lock_vb, lock = svg_parts(BRAND, "loadkit-lockup.svg")
    word_vb, word = svg_parts(BRAND, "loadkit-wordmark.svg")
    OUT.mkdir(parents=True, exist_ok=True)
    pages = {}

    # cover 2:3 - mark stacked over wordmark
    ms = 300 / MARK_INK_W
    pages["cover"] = (600, 900, page(600, 900,
        f'<g color="{LIME}" filter="url(#gl)" '
        f'transform="translate(300 330) scale({ms:.4f}) translate({-MARK_CX} {-MARK_CY})">{MARK}</g>'
        f'<g fill="{LIME}" filter="url(#gl)" '
        f'transform="translate(110 560) scale({380 / word_vb[2]:.4f})">{word}</g>',
        defs("58%", "40%", "0.17", "12")))

    # capsule wide - horizontal lockup
    ls = 660 / lock_vb[2]
    pages["capsule"] = (920, 430, page(920, 430,
        f'<g color="{LIME}" filter="url(#gl)" transform="translate(130 '
        f'{(430 - lock_vb[3] * ls) / 2:.1f}) scale({ls:.4f})">{lock}</g>',
        defs("52%", "50%", "0.15", "11")))

    # hero - atmosphere only, no wordmark (Steam overlays the logo slot here)
    hs = 760 / MARK_INK_W
    pages["hero"] = (1920, 620, page(1920, 620,
        f'<g color="{LIME}" opacity="0.10" '
        f'transform="translate(1520 300) scale({hs:.4f}) translate({-MARK_CX} {-MARK_CY})">{MARK}</g>',
        defs("46%", "52%", "0.14", "10")))

    # logo - lockup with alpha, no ground
    ls2, pad = 1100 / lock_vb[2], 40
    lw, lh = int(1100 + pad * 2), int(lock_vb[3] * ls2 + pad * 2)
    pages["logo"] = (lw, lh, page(lw, lh,
        f'<g color="{LIME}" transform="translate({pad} {pad}) scale({ls2:.4f})">{lock}</g>',
        "", ground=False))

    for name, (w, h, markup) in pages.items():
        tmp = OUT / f".{name}.svg"
        tmp.write_text(markup)
        subprocess.run(["rsvg-convert", "-w", str(w), "-h", str(h),
                        str(tmp), "-o", str(OUT / f"{name}.png")], check=True)
        tmp.unlink()
        print(f"{name:8s} {w}x{h}")

    # icon - the SMALL mark, because Steam draws this at 16-32px
    subprocess.run(["rsvg-convert", "-w", "256", "-h", "256",
                    str(BRAND / "loadkit-icon-small.svg"), "-o", str(OUT / "icon.png")], check=True)
    print("icon     256x256")


if __name__ == "__main__":
    main()
