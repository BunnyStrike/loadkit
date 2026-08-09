import type { AppEntry, AppSource, InstallResult } from '../../shared/types';
import type { InstallProgress, RunnerDeps, RunnerTarget, StreamProc } from './types';
import { NotImplementedError } from './types';
import { getRunner } from './registry';
import type { AppImageDeps } from './appimage';

export interface InstallerDeps {
  platform: NodeJS.Platform;
  home: string;
  run: (cmd: string, args: string[]) => { status: number | null };
  spawnStream: (cmd: string, args: string[]) => StreamProc;
  spawn: (cmd: string, args: string[], opts: object) => unknown;
  appImage: AppImageDeps;
  emit: (p: InstallProgress) => void;
}

/** TEMPORARY compatibility shim — remove in Task 7, once the catalog stops emitting the
 *  legacy shape. No live catalog entry has `sources[]` yet (Task 6 adds the field, Task 7
 *  migrates the data): every app published today — including everything already shipped to
 *  production — carries only the legacy `runnerType`/`installSource`/`sha256` triple. Without
 *  this fallback, `resolveSource` would return `undefined` for all of them, and every
 *  currently-published app would silently stop installing/updating/launching the moment this
 *  dispatcher went out, with `launch()` in particular no-op'ing with no error at all.
 *
 *  Synthesizes a single source from the legacy fields, "serving" whatever platform the NAMED
 *  RUNNER declares in its own `platforms` — not a hardcoded `'linux'` guess. That keeps the
 *  fallback honest for a legacy entry naming `winget`: it resolves on win32, not on linux.
 *  If `runnerType` is absent, or names a runner the registry doesn't know, or that runner
 *  doesn't serve `platform`, this returns `undefined` (not-available) rather than guessing —
 *  the legacy shape has no explicit per-platform data to fall back on beyond the runner's own
 *  declaration, so "can't tell" reads as "not available", the same safe default as an empty
 *  `sources[]`. */
function legacySource(entry: AppEntry, platform: NodeJS.Platform): AppSource | undefined {
  if (!entry.runnerType) return undefined;
  const runner = getRunner(entry.runnerType);
  if (!runner || !runner.platforms.includes(platform)) return undefined;
  return { platform, runnerType: entry.runnerType, installSource: entry.installSource ?? '', sha256: entry.sha256 };
}

/** Picks the source (if any) on `entry` that serves `platform`. Returns `undefined` — never
 *  throws — when nothing matches: "not available on this platform" is a state the renderer
 *  reads to decide whether an Install button renders at all, not an error condition. First
 *  match wins when two sources serve the same platform (e.g. flatpak + appimage both list
 *  'linux'); source order is editorial and visible in the admin, so inventing a precedence
 *  rule here would be a hidden policy the operator can't see or control.
 *
 *  When `entry.sources` is present at all (even `[]`), it is authoritative and the legacy
 *  fields are ignored entirely — an entry that has been migrated to `sources[]` must not have
 *  stale legacy fields quietly resurrected. Only an entry with NO `sources` falls back to
 *  `legacySource` (see its comment — a temporary Task-7 shim). */
export function resolveSource(entry: AppEntry, platform: NodeJS.Platform): AppSource | undefined {
  if (entry.sources) return entry.sources.find((s) => s.platform === platform);
  return legacySource(entry, platform);
}

const NOT_AVAILABLE: InstallResult = { ok: false, error: 'not available on this platform' };

export function createInstaller(deps: InstallerDeps) {
  const emitFor = (id: string) => (p: Omit<InstallProgress, 'id'>) => deps.emit({ id, ...p });

  function runnerDepsFor(id: string): RunnerDeps {
    return {
      run: deps.run,
      spawnStream: deps.spawnStream,
      spawn: deps.spawn,
      home: deps.home,
      onProgress: emitFor(id),
      appImage: deps.appImage,
    };
  }

  // Resolves an entry down to the runner + target it dispatches to, or `undefined` when this
  // platform isn't served (the not-available state). A source that names a `runnerType` the
  // registry doesn't know is a DIFFERENT case — a data problem the operator must fix, not a
  // state a player can be in — so that path throws NotImplementedError instead.
  function resolve(entry: AppEntry): { runner: NonNullable<ReturnType<typeof getRunner>>; target: RunnerTarget } | undefined {
    const source = resolveSource(entry, deps.platform);
    if (!source) return undefined;
    const runner = getRunner(source.runnerType);
    if (!runner) throw new NotImplementedError(`${source.runnerType} (${deps.platform})`);
    return {
      runner,
      target: {
        installSource: source.installSource,
        sha256: source.sha256,
        launchTarget: source.launchTarget,
        name: entry.name,
      },
    };
  }

  return {
    isInstalled(entry: AppEntry): boolean {
      const d = resolve(entry);
      if (!d) return false;
      return d.runner.isInstalled(d.target, runnerDepsFor(entry.id));
    },
    async install(entry: AppEntry): Promise<InstallResult> {
      const d = resolve(entry);
      if (!d) return NOT_AVAILABLE;
      return d.runner.install(d.target, runnerDepsFor(entry.id));
    },
    async uninstall(entry: AppEntry): Promise<InstallResult> {
      const d = resolve(entry);
      if (!d) return NOT_AVAILABLE;
      return d.runner.uninstall(d.target, runnerDepsFor(entry.id));
    },
    launch(entry: AppEntry): void {
      const d = resolve(entry);
      if (!d) return; // not-available is a no-op here, same state as everywhere else
      d.runner.launch(d.target, runnerDepsFor(entry.id));
    },
  };
}
