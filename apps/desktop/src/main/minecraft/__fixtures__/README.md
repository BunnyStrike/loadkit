# Prism instance fixtures

A fixture with no provenance is indistinguishable from one somebody invented, so:

| | |
|---|---|
| Captured | 2026-08-13 |
| From | the operator's Valve Steam Machine (SteamOS), machine-id `efa325b94cfe4f8e86c9cbe1af0b08ef` |
| Prism | Prism Launcher 11.0.3, flatpak from Flathub, **`user`** scope |
| Path | `~/.var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher/instances/26.2/` |
| Created by | a human launching Prism and playing Minecraft, not by a script |

`instance-vanilla/` is a byte-for-byte copy of a real instance's `instance.cfg` and
`mmc-pack.json`. Do not hand-edit them to make a test pass — add a second fixture instead, and
record where it came from.

## What the real directory taught us

These are the facts a parser has to survive, all observed on the device rather than assumed.

**1. `instances/` contains entries that are not instances.** Alongside the two real instance
directories it holds a **`.tmp/` directory** and an `instgroups.json` file. A scanner that treats
every child of `instances/` as an instance will invent a `.tmp` instance. Identify an instance by
the presence of `instance.cfg`, not by being a directory.

**2. `instance.cfg` is INI with a section header.** The first line is `[General]`, so a naive
split-on-`=` over every line has a header line to skip. Values may be empty
(`PostExitCommand=`), may contain `=` (`Env={}`), and may be JSON-ish (`linkedInstances=[]`).

**3. The display name is NOT unique, and is NOT the directory name.** Both captured instances
carry `name=26.2` while their directories are `26.2` and `26.2(1)` — Prism's auto-suffix for a
duplicate. So:

- the **id** must be the DIRECTORY name, which is unique and is what `--launch` takes;
- the **name** comes from `name=` in `instance.cfg` and can collide with another instance's;
- any UI listing instances must therefore disambiguate rather than assume the name identifies the
  row, or a user pinning "26.2" cannot tell which one they picked.

Directory names are user-facing strings, not slugs — never interpolate one into a shell command
unquoted.

**4. `minecraft/saves/` may not exist.** The `26.2` instance has one world (`New World`);
`26.2(1)` has no `saves` directory at all. Reading worlds must yield `[]` for a missing directory
rather than throwing.

**5. The Minecraft version lives in `mmc-pack.json`**, not `instance.cfg` — under the component
whose `uid` is `net.minecraft` (here `"version": "26.2"`).

## Deliberately NOT captured, and why

Task 0b of the plan also asked for two launch edge cases (`--launch` with a nonexistent world, and
a second `--launch` while Prism is already running) and whether the data directory predates first
launch. Those are unanswered:

- both launch probes start Minecraft **on the operator's living-room machine**, which is intrusive
  to run remotely and unattended;
- the predates-first-launch question needs a clean install, i.e. uninstalling the operator's
  working Prism.

Neither blocks reading instances from disk. They gate the launch behaviour in Task 3, which is
already written — so they are verification of shipped code, not a prerequisite. Run them with a
human at the device.
