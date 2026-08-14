import { join } from 'node:path';

/** One Prism instance as the hub needs it.
 *
 *  `id` is the DIRECTORY name, not the display name, for two reasons: it is what Prism's
 *  `--launch` takes, and it is the only unique thing here. Both instances on the operator's
 *  Steam Machine carry `name=26.2` while their directories are `26.2` and `26.2(1)` — Prism's
 *  auto-suffix for a duplicate name. Anything that identifies an instance by `name` will
 *  conflate them. */
export interface PrismInstance {
  id: string;
  name: string;
  iconKey?: string;
  worlds: string[];
}

export interface InstanceFsDeps {
  listDirs(p: string): string[];
  /** null when the file does not exist. That doubles as "this directory is not an instance",
   *  which is why there is no separate `exists` dep — a dep nobody calls is a dep nobody
   *  maintains. */
  readText(p: string): string | null;
}

/** Worlds live under `<instance>/minecraft/saves`, NOT `.minecraft/saves`.
 *
 *  The implementation plan said `.minecraft`, inherited from MultiMC's layout. Verified against
 *  the real device on 2026-08-13 (Prism 11.0.3, flatpak): an `ls -a` of a live instance shows
 *  `minecraft` with no dot, and the dotted path does not exist. The dotted spelling would have
 *  found zero worlds on every instance while looking perfectly healthy. */
const SAVES = ['minecraft', 'saves'];

/** Prism's instance.cfg is INI: a `[General]` section header followed by key=value lines.
 *
 *  Values may be empty (`PostExitCommand=`) and may themselves contain `=` (`Env={}`), so split
 *  on the FIRST `=` only.
 *
 *  A line with no `=` is ignored, which is what skips the `[General]` header — there is
 *  deliberately no separate `startsWith('[')` branch. One was written here and then deleted:
 *  mutation testing showed the whole suite still passed with it removed, because the header
 *  carries no `=` and never reached it. An untested branch that cannot be made to fail is how
 *  decorative tests get written around it later. */
function parseCfg(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

/**
 * Every Prism instance under `instancesDir`, in directory order.
 *
 * An instance is identified by HAVING an `instance.cfg`, never by merely being a directory: the
 * real `instances/` folder also contains a `.tmp` working directory and an `instgroups.json`
 * file, and a scanner that trusts the listing invents a `.tmp` instance.
 *
 * Never throws. A missing saves directory yields `[]` worlds — a freshly created instance has no
 * `saves` folder at all until it is played once.
 */
export function readInstances(instancesDir: string, fs: InstanceFsDeps): PrismInstance[] {
  const out: PrismInstance[] = [];
  for (const id of fs.listDirs(instancesDir)) {
    const raw = fs.readText(join(instancesDir, id, 'instance.cfg'));
    if (raw === null) continue;
    const cfg = parseCfg(raw);
    // Sorted so the hub's order is stable across refreshes; the filesystem's order is not.
    const worlds = [...fs.listDirs(join(instancesDir, id, ...SAVES))].sort();
    // `cfg.name || id` also covers `name=` with an empty value, not just a missing key.
    const instance: PrismInstance = { id, name: cfg.name || id, worlds };
    if (cfg.iconKey) instance.iconKey = cfg.iconKey;
    out.push(instance);
  }
  return out;
}
