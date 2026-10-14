import { isAbsolute, join } from 'node:path';
import { heroicConfigRoots, type EpicScanDeps } from './library-scan';
import { epicAppId } from './provider';

/** One Heroic-managed Epic install. Heroic's files are READ-ONLY to Loadkit: nothing here writes. */
export interface HeroicInstall {
  appName: string; title: string; installPath: string; executable: string; version: string; platform: string;
  prefix: string | null;
}

function str(v: unknown): string | null { return typeof v === 'string' && v.length > 0 ? v : null; }
function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

function readJson(deps: EpicScanDeps, path: string): unknown {
  try {
    if (!deps.exists(path)) return null;
    return JSON.parse(deps.readFile(path));
  } catch { return null; }
}

function configuredPrefix(deps: EpicScanDeps & { isDirectory(p: string): boolean }, root: string, appName: string): string | null {
  const config = obj(readJson(deps, join(root, 'GamesConfig', `${appName}.json`)));
  if (!config) return null;
  const value = str(obj(config[appName])?.winePrefix) ?? str(config.winePrefix);
  try { return value && isAbsolute(value) && !value.includes('\0') && deps.isDirectory(value) ? value : null; } catch { return null; }
}

/** Find one Heroic-installed Epic game. Only Heroic locations are consulted. Never throws. */
export function findHeroicInstall(deps: EpicScanDeps & { isDirectory(p: string): boolean }, appName: string): HeroicInstall | null {
  try {
    if (!epicAppId.safeParse(appName).success) return null;
    for (const root of heroicConfigRoots(deps)) {
      const installed = obj(readJson(deps, join(root, 'legendaryConfig', 'legendary', 'installed.json')));
      const record = obj(installed?.[appName]);
      if (!record) continue;
      const installPath = str(record.install_path), executable = str(record.executable);
      const version = str(record.version), platform = str(record.platform);
      if (!installPath || !executable || !version || !platform || !platform.startsWith('Win')) continue;
      const title = str(record.title) ?? appName;
      let prefix = configuredPrefix(deps, root, appName);
      if (!prefix) {
        const guess = join(deps.homeDir(), 'Games', 'Heroic', 'Prefixes', title);
        try { prefix = title.includes('/') || title === '.' || title === '..' ? null : deps.isDirectory(guess) ? guess : null; } catch { prefix = null; }
      }
      return { appName, title, installPath, executable, version, platform, prefix };
    }
  } catch { /* unreadable Heroic state means no adoptable install */ }
  return null;
}

const LEGENDARY = /^legendary(?:\.(?:exe|py|pyz|AppImage))?$/i;
const basenameOf = (token: string) => token.replace(/^["']|["']$/g, '').split('/').pop() ?? '';

/**
 * True when a process may be writing this game's files: anything whose command line references the install
 * folder (path-prefix boundary), or a Legendary process naming the app as its own argument (Heroic's update,
 * repair and verify name the app, not the folder). Command lines containing any `exclude` path (Loadkit's own
 * Wine prefix for this game, Loadkit's own Legendary) are Loadkit's and are skipped.
 */
export function heroicIsRunning(deps: { listProcesses(): { pid: number; cmdline: string }[] },
  install: Pick<HeroicInstall, 'installPath'> & { appName?: string }, options: { exclude?: string[] } = {}): boolean {
  const base = install.installPath.replace(/\/+$/, '');
  if (!base) return false;
  const exclude = (options.exclude ?? []).map(path => path.replace(/\/+$/, '')).filter(Boolean);
  return deps.listProcesses().some(({ cmdline }) => {
    if (exclude.some(path => cmdline.includes(path))) return false;
    for (let at = cmdline.indexOf(base); at !== -1; at = cmdline.indexOf(base, at + 1)) {
      const next = cmdline[at + base.length];
      if (next === undefined || next === '/' || next === '\0' || /\s/.test(next)) return true;
    }
    if (!install.appName) return false;
    const tokens = cmdline.split(/\s+/);
    return tokens.includes(install.appName) && tokens.some(token => LEGENDARY.test(basenameOf(token)));
  });
}
