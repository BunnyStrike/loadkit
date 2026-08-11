"""Shared geometry and helpers for Loadkit's brand asset scripts.

Both build-wordmark.py (regenerates the wordmark/lockup SVGs) and build-steam-art.py
(renders Steam library art from those SVGs) need the same mark geometry and, for
build-steam-art.py, the same "read a brand SVG's viewBox and inner <g> groups" logic.
Kept here once so neither script carries a hand-duplicated copy that can drift.
"""
import re
import sys
from pathlib import Path

GROUND, LIME = "#0b0d11", "#c6ff3a"

# Mark geometry, kept in sync with loadkit-mark.svg by hand (these scripts must not
# depend on parsing the mark file's stroke attributes).
MARK = (
    '<path d="M 44.9 164 L 44.9 68 L 128 20 L 211.1 68 L 211.1 164 L 128 212 Z" fill="none" '
    'stroke="currentColor" stroke-width="17" stroke-linejoin="round"/>'
    '<polygon points="92,61 120,61 120,141 166,141 166,171 92,171" fill="currentColor" '
    'stroke="currentColor" stroke-width="8" stroke-linejoin="round"/>'
)
# The STROKED ink bounds and their centre (paths inset 8.5 by half the 17-unit stroke), not
# anything derived from the viewBox - optical alignment needs the ink, not the canvas.
MARK_INK_W, MARK_CX, MARK_CY = 183.2, 128.0, 116.0


def svg_parts(brand_dir: Path, name: str):
    """Read `name` from brand_dir and return (viewBox, inner top-level <g> markup)."""
    src = (brand_dir / name).read_text()
    vb = [float(v) for v in re.search(r'viewBox="([^"]+)"', src).group(1).split()]
    inner = "".join(re.findall(r"^  (<g .*?</g>)$", src, re.M | re.S))
    if not inner:
        sys.exit(f"{name}: no top-level <g> groups found - did the file format change?")
    return vb, inner
