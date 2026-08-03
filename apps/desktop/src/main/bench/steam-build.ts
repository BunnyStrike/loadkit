import { join } from 'node:path';
import { parseKeyValues, type KVNode } from '../steam/keyvalues';

// Reuses keyvalues.ts's existing TEXT KeyValues parser (the same one library-scan.ts's
// parseAppManifest already reads appmanifest_*.acf with) rather than hand-rolling a second VDF
// parser — see that file's header comment for why a bespoke parser exists at all instead of
// @node-steam/vdf: it must never throw on a corrupt file, matching the fail-closed contract
// below.

export interface SteamBuildDeps {
  readFile: (path: string) => string;
}

function asNode(v: string | KVNode | undefined): KVNode | null {
  return v && typeof v === 'object' ? v : null;
}

/** Extract the Steam `buildid` from an appmanifest_*.acf's text, or null if the field is
 *  missing or the file doesn't parse as a manifest at all. This is deliberately the ONLY
 *  thing this function reports on: `buildid`, not a marketing version. A marketing version
 *  string (e.g. "2.31") is not written anywhere on disk by Steam, so it cannot be read — only
 *  compared against a stored value that could drift from the truth with no way to notice. The
 *  buildid, in contrast, is exactly what steamcmd/Steam itself bumps on every content push, so
 *  it can never silently go stale the way a hand-maintained marketing string could. */
export function parseBuildId(text: string): string | null {
  const state = asNode(parseKeyValues(text).AppState);
  if (!state) return null;
  const buildid = state.buildid;
  return typeof buildid === 'string' && buildid.length > 0 ? buildid : null;
}

/** Read the installed build id for `appId` from `<steamRoot>/steamapps/appmanifest_<appId>.acf`.
 *  `steamRoot` is whichever Steam library root the game actually lives under (the main install,
 *  or a secondary library/SD card) — callers that already resolved that via a library scan
 *  (see steam/library-scan.ts's InstalledGame.libraryPath) pass it straight through here.
 *
 *  Fails closed to null on ANY problem — missing file, unreadable file, or a manifest that
 *  doesn't parse into a buildid — because an unknown build must never be silently treated as a
 *  match. preflight.ts is the caller that turns this null into a `build-unknown` refusal (or an
 *  unverified pass, depending on the target's buildMismatchPolicy). */
export function readInstalledBuildId(appId: string, steamRoot: string, deps: SteamBuildDeps): string | null {
  try {
    const text = deps.readFile(join(steamRoot, 'steamapps', `appmanifest_${appId}.acf`));
    return parseBuildId(text);
  } catch {
    return null;
  }
}
