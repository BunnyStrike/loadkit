// A benchmark run that died hard (SIGKILL, power loss) can leave rigbench's limiter overrides in
// the game's folder, e.g. a dxvk.conf forcing vsync off for normal play. rigbench resolves its
// journal at its next start, but that may be never; LoadKit runs the restore itself on launch.
// Never rejects: a failed restore is logged and retried next launch, and never blocks startup.

export interface LimiterRestoreDeps {
  journalExists: () => boolean;
  /** The cached rigbench binary's path, or null when none is cached. */
  cachedRunner: () => string | null;
  storePath: string;
  run: (bin: string, args: string[]) => Promise<{ code: number | null }>;
  log: (msg: string) => void;
}

export async function restoreLeftoverLimiters(deps: LimiterRestoreDeps): Promise<'none' | 'restored' | 'failed' | 'no-runner'> {
  try {
    if (!deps.journalExists()) return 'none';
    const bin = deps.cachedRunner();
    if (!bin) {
      deps.log('[loadkit] a benchmark left frame-limiter overrides behind, but no rigbench is cached to restore them');
      return 'no-runner';
    }
    const { code } = await deps.run(bin, ['limiters', 'restore', '--store', deps.storePath]);
    if (code === 0) return 'restored';
    deps.log(`[loadkit] rigbench limiters restore exited ${String(code)}; will retry next launch`);
    return 'failed';
  } catch (err) {
    deps.log(`[loadkit] could not restore benchmark frame limiters: ${err instanceof Error ? err.message : String(err)}`);
    return 'failed';
  }
}
