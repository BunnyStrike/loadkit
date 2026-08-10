# Loadkit brand marks

Lives next to `src/renderer/styles/tokens.css` because that file is the palette source of
truth and `apps/loadkit-site` already copies from it — same precedent for the marks.

## The files

| File | Use | Colour |
|---|---|---|
| `loadkit-mark.svg` | Primary mark (hexagon + L). 24px and up | `currentColor` — tints per theme |
| `loadkit-mark-small.svg` | 16–24px: favicon, tray icon, dense UI | `currentColor` |
| `loadkit-wordmark.svg` | "Loadkit" alone, outlined | `currentColor` |
| `loadkit-lockup.svg` | Horizontal mark + wordmark. The default logo | `currentColor` |
| `loadkit-icon.svg` | App icon / Steam tile. Self-contained ground + glow | Locked to `lime` |
| `loadkit-icon-small.svg` | 16–32px slots of the icon families | Locked to `lime` |
| `loadkit-og.svg` | 1200×630 social card | Locked to `lime` |

## Why there are two marks

The hexagon ring collapses into an unreadable blob below about 24px — rendered and checked at
16/24/32. Rather than ship one mark that fails small, the L stands alone at 16px and the
hexagon comes back at 24px+. Don't scale `loadkit-mark.svg` down past 24px; the icon families
built below already make this substitution for you.

## Colour

`loadkit-mark*.svg`, `loadkit-wordmark.svg` and `loadkit-lockup.svg` use `currentColor`, so
they inherit the surrounding element's `color`. Set it to `var(--accent)` and they re-tint with
the active theme — lime, revealed, ember, cobalt, crate. That is deliberate: the app ships five
palettes and a mark with lime baked in clashes on the other four.

The `loadkit-icon*` and `loadkit-og` files are the exception — an OS-level icon or a social card
can't inherit anything, so they lock to lime (`#c6ff3a`) on `#0b0d11`. Contrast is 16.45:1.

The glow in the icon (`feGaussianBlur` tinted toward `accent-glow`) mirrors the focus-ring
treatment in `tokens.css` — the halo is the product's signature, so the icon carries it. It is
deliberately absent from `loadkit-icon-small.svg`: below 32px a bloom just smears.

## The wordmark is outlined

"Loadkit" is Chakra Petch Bold converted to paths, so the logo doesn't depend on the font being
installed or loaded. Chakra Petch is OFL-licensed; outlining glyphs into a logo is permitted.

Only regenerate if the text, weight, or tracking changes:

```bash
python3 -m venv .venv && .venv/bin/pip install fonttools brotli
.venv/bin/python apps/loadkit-desktop/brand/scripts/build-wordmark.py
```

The font is **not** vendored — the script reads it out of loadkit-site's `next/font` build
output, which is gitignored. On a fresh checkout run `pnpm --filter @novalite/loadkit-site build`
first, or pass a path to any Chakra Petch Bold `.woff2`/`.ttf` as the first argument.

Note the mark geometry is duplicated inside that script (`MARK`). If you edit
`loadkit-mark.svg`, edit it there too — the lockup won't pick the change up on its own.

## Where the rasters go

Nothing binary is committed *here*; the generated icon families live where their build expects
them.

**Desktop app** — `electron-builder.yml` sets `buildResources: build`, so it picks up
`apps/loadkit-desktop/build/icon.{png,icns,ico}` automatically. Those are committed. The `.icns`
and `.ico` use `loadkit-icon-small.svg` for their 16/24/32 slots and the full icon above that.

**Site** — `apps/loadkit-site/app/` uses Next's metadata file conventions, so
`favicon.ico`, `icon.svg`, `apple-icon.png` and `opengraph-image.png` are wired up by being
present; there is no `<link>` markup to maintain. `apple-icon.png` is rendered full-bleed
(`-b '#0b0d11'` fills the rounded corners) because iOS applies its own mask.

To rebuild them:

```bash
cd apps/loadkit-desktop/brand
for s in 48 64 128 256 512 1024; do rsvg-convert -w $s -h $s loadkit-icon.svg -o /tmp/full-$s.png; done
for s in 16 24 32; do rsvg-convert -w $s -h $s loadkit-icon-small.svg -o /tmp/small-$s.png; done
# .icns: assemble a .iconset (small artwork in the 16/32 slots) then `iconutil -c icns`
# .ico:  Pillow, sizes 16/24/32/48/64/128/256, small artwork for the first three
cp /tmp/full-1024.png ../build/icon.png

rsvg-convert -w 180 -h 180 -b '#0b0d11' loadkit-icon.svg -o ../../loadkit-site/app/apple-icon.png
rsvg-convert -w 1200 -h 630 loadkit-og.svg -o ../../loadkit-site/app/opengraph-image.png
cp ../build/icon.ico ../../loadkit-site/app/favicon.ico
```
