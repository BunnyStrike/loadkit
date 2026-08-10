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

/** Picks the source (if any) on `entry` that serves `platform`. Returns `undefined` — never
 *  throws — when nothing matches: "not available on this platform" is a state the renderer
 *  reads to decide whether an Install button renders at all, not an error condition. First
 *  match wins when two sources serve the same platform (e.g. flatpak + appimage both list
 *  'linux'); source order is editorial and visible in the admin, so inventing a precedence
 *  rule here would be a hidden policy the operator can't see or control.
 *
 *  Task 7 removed the legacy runnerType/installSource/sha256 top-level fields (and the
 *  fallback this function used to have for reading them) once its migration folded every
 *  catalog row into `sources[]` — `entry.sources` is the only shape this reads now. */
export function resolveSource(entry: AppEntry, platform: NodeJS.Platform): AppSource | undefined {
  return entry.sources?.find((s) => s.platform === platform);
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
    async update(entry: AppEntry): Promise<InstallResult> {
      const d = resolve(entry);
      if (!d) return NOT_AVAILABLE;
      return d.runner.update(d.target, runnerDepsFor(entry.id));
    },
    launch(entry: AppEntry): void {
      const d = resolve(entry);
      if (!d) return; // not-available is a no-op here, same state as everywhere else
      d.runner.launch(d.target, runnerDepsFor(entry.id));
    },
  };
}
