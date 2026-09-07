---
visibility: operator
tagline: The Loadkit desktop app — a game launcher for every platform
---

## What it is

A desktop app that launches games from Lutris, Prism (Minecraft), Heroic (Epic/GOG), and
Steam — cataloging all of them, favorites, and playtime across one library. It works offline
(caching the catalog and queuing writes); auth and library syncing are optional.

## Who it's for

Linux, macOS, and Windows users with games across multiple launchers who want one "Add to
Steam" shortcut that actually works.

## What you do in it

- **Browse and launch games:** the app auto-discovers installed games from every launcher and
  shows them in a unified grid. Favorite any game and "Add to Steam" creates a shortcut that
  appears in Steam and Game Mode. Shortcut art is auto-sourced from Steam's own cache (no
  extra download).
- **Sign in for sync (optional):** create an account to sync your favorites and playtime across
  machines. Auth is optional — the app works fully offline without it.
- **Loadkit sends a daily usage report.** The app shows a one-time usage report screen on first
  launch and then sends one small anonymous heartbeat each day (app version, platform, device
  type, window mode, whether the last session ended cleanly, the last update's outcome, timezone,
  language, and a random install ID). It never collects games, library, account, paths, hardware
  IDs, or IP addresses. The usage report can be disabled in Settings under Usage report, and the
  aggregate counts appear on Insights under the loadkit-catalog dashboard.

## Where it stands

Live since 2026-07-23. Linux (AppImage) is fully available; macOS and Windows builds are in
development (Electron works; Steam integration and the Game Mode experience are the blockers).
Auto-update from a published feed is live and has been validated on hardware.
