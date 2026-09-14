# Spider-Man Remastered — curated benchmark save

The operator-authored save that the `spider-man-remastered` fixed_route swaps in (via
`internal/saveswap`) to measure an identical, demanding, repeatable scene on every device.
Created 2026-07-26.

## Files (snapshot of the game's per-account save dir)
- `slot0-s-manual-1.save` — the curated **Manual Save 1**, made at the chosen crowded scene.
- `slot0-s.save` — the autosave at the same point (so a `CONTINUE` also lands the scene).
- `-userprefs.save` — prefs/settings, so the bench runs at KNOWN graphics settings (determinism).

## How it's installed
The save dir on disk is `…/compatdata/1817070/pfx/drive_c/users/steamuser/Documents/Marvel's
Spider-Man Remastered/<STEAMID64>/`. saveswap backs up the user's dir, installs THESE files into
that `<STEAMID64>` subdir, benches, then restores. Steam Cloud MUST be guarded first (it's enabled
for this app) or the swap would sync over the user's real cloud saves.

## CAVEATS (verify when finishing the runner)
- **Account-lock:** these saves were authored under Steam ID `76561197969473924`. Spider-Man may
  refuse a save from a DIFFERENT account — the runner must install into the *current* user's
  `<STEAMID64>` subdir, and cross-account loadability is UNVERIFIED. If it's account-locked, each
  operator authors their own benchmark save (the framework supports that — it's just a per-box cache).
- **Scene not yet documented** — load `slot0-s-manual-1` + screenshot when building the runner, to
  (a) confirm the scene is crowded/demanding and (b) author the `verify:` determinism marker.
