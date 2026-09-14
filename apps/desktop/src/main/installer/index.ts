import type { AppEntry, InstallResult } from '../../shared/types';
import type { InstallProgress, RunFn, RunnerDeps, RunnerTarget, StreamProc } from './types';
import { NotImplementedError } from './types';
import { getRunner } from './registry';
import { resolveSource } from '../../shared/sources';
import type { AppImageDeps } from './appimage';

export interface InstallerDeps {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  run: RunFn;
  spawnStream: (cmd: string, args: string[]) => StreamProc;
  spawn: (cmd: string, args: string[], opts: object) => unknown;
  appImage: AppImageDeps;
  emit: (p: InstallProgress) => void;
}

// Moved to shared/sources.ts so the RENDERER resolves a source exactly the way dispatch does
// (Detail.tsx used to hardcode 'linux'). Re-exported here because this module is where the
// dispatcher's callers already look for it.
export { resolveSource } from '../../shared/sources';

const NOT_AVAILABLE: InstallResult = { ok: false, error: 'not available on this platform' };

export function createInstaller(deps: InstallerDeps) {
  const emitFor = (id: string) => (p: Omit<InstallProgress, 'id'>) => deps.emit({ id, ...p });

  function runnerDepsFor(id: string): RunnerDeps {
    return {
      run: deps.run,
      spawnStream: deps.spawnStream,
      spawn: deps.spawn,
      home: deps.home,
      env: deps.env,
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
