import type { DeveloperStore } from './store';

/** `--dev-mode` on the command line, or `LOADKIT_DEV_MODE=1`, turns developer mode on at start.
 *  It only does what the Settings switch does: no tool turns on and nothing starts listening. */
export function devModeRequested(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): boolean {
  return argv.includes('--dev-mode') || env['LOADKIT_DEV_MODE'] === '1';
}

/** Removes the flag from this process's own argv and env, in place. */
export function stripDevModeFlag(argv: string[], env: Record<string, string | undefined>): void {
  for (let i = argv.length - 1; i >= 0; i--) if (argv[i] === '--dev-mode') argv.splice(i, 1);
  delete env['LOADKIT_DEV_MODE'];
}

/** Applies the flag once, before the window opens. Never throws. */
export function applyDevModeFlag(store: Pick<DeveloperStore, 'read' | 'write' | 'appendHistory'>, now: () => number): boolean {
  try {
    if (store.read().unlocked) return false;
    store.write({ unlocked: true });
    store.appendHistory({ at: now(), event: 'mode-on', detail: 'launch flag' });
    return true;
  } catch {
    return false;
  }
}
