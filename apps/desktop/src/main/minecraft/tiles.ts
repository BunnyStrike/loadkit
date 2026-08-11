import type { AppEntry } from '../../shared/types';
import { steamLaunchSpec } from '../steam/launch';
import { prismArgs, type Tile } from './launch';

// UNVERIFIED — no hardware check has confirmed this quoting is what Steam's runtime actually
// expects. Steam's shortcuts.vdf LaunchOptions is a SINGLE space-joined string (steamLaunchSpec's
// flatpak branch does `extraArgs.join(' ')`) that STEAM ITSELF re-splits into argv at launch
// time — nothing in this repo does that split. The double-quote-wrap / backslash-escape
// convention below is inferred BY ANALOGY from steam/keyvalues.ts's tokenizer, which parses a
// DIFFERENT VDF format: the TEXT KeyValues files (libraryfolders.vdf, appmanifest_*.acf), not the
// BINARY shortcuts.vdf that LaunchOptions lives in. No code path in this repo, and no test here,
// exercises Steam actually splitting a quoted LaunchOptions string — that only happens inside the
// Steam client. What would settle it: a hardware check on a real Steam install, pinning a world
// whose name genuinely needs quoting (a space, or a quote/backslash) and confirming Prism opens
// that exact world. If the inference is wrong, the failure is silent, not visible: the tile opens
// the wrong world (or fails to open one at all) with no error surfaced anywhere.
//
// `prismArgs` only guards the instance id (an internal directory name that never legitimately
// has a space). `target.world` and `target.address` are free text the PLAYER typed — "My Base"
// is an entirely ordinary world name — so unlike the instance id there is no narrow "legitimate"
// charset to allowlist against. Quoting (not refusing) is the right call: it preserves whatever
// the player actually named their world/server instead of rejecting an everyday value. A raw
// control character (newline, CR, NUL) is the one case that stays refused — it has no defined
// meaning inside a single-line LaunchOptions string regardless of quoting, so failing closed
// beats silently embedding one.
function quoteLaunchArg(value: string): string {
  if (/[\x00-\x1f]/.test(value)) {
    throw new Error(`minecraft tile: value contains a control character: ${JSON.stringify(value)}`);
  }
  if (!/[\s"\\]/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** A pinned tile is the Prism catalog entry launched with extra args, so it reuses the exact
 *  exe/startDir resolution every other shortcut uses — only launchOptions and the NAME differ.
 *  The name is the player's tile ("My Base"), never "Prism Launcher": a library full of
 *  identical launcher entries is the experience this feature exists to remove. */
export function tileShortcutSpec(
  tile: Tile,
  prismEntry: AppEntry,
  home: string,
): { name: string; exe: string; launchOptions: string; startDir: string } {
  const args = prismArgs(tile).map(quoteLaunchArg);
  const spec = steamLaunchSpec(prismEntry, 'linux', home, args);
  return { name: tile.name, ...spec };
}
