import { readFileSync, readdirSync } from 'node:fs';

/** Set on every pushed game Loadkit starts, and inherited by whatever it starts, so a Loadkit that
 *  has restarted can tell which running processes are pushed games. `<game>/<track>/<build>/<started ms>`. */
export const RUN_ENV = 'LOADKIT_PUSHED_RUN';

/** State and process group from /proc/<pid>/stat. The name field can hold spaces and brackets, so read after the last one. */
function statOf(pid: string): { state: string; group: number } | null {
  try {
    const f = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const [state, , group] = f.slice(f.lastIndexOf(')') + 2).split(' ');
    return { state: state!, group: Number(group) };
  } catch { return null; }
}
const pids = (): string[] | null => { try { return readdirSync('/proc').filter(n => /^\d+$/.test(n)); } catch { return null; } };

/** Whether anything in this process group is still running. A zombie (ended, not yet collected) is not. */
export function groupAlive(group: number): boolean {
  try { process.kill(-group, 0); } catch { return false; }
  const all = pids();
  if (!all?.length) return true; // no /proc to ask (macOS): the signal check is the answer
  return all.some((p) => { const s = statOf(p); return s?.group === group && s.state !== 'Z' && s.state !== 'X'; });
}

/** Pushed games still running from before this Loadkit started. Other users' processes can't be read and are skipped. */
export function findPushedRuns(): Array<{ pid: number; run: string }> {
  const found = new Map<number, string>();
  for (const p of pids() ?? []) {
    let env: string;
    try { env = readFileSync(`/proc/${p}/environ`, 'utf8'); } catch { continue; }
    const run = env.split('\0').find(v => v.startsWith(`${RUN_ENV}=`))?.slice(RUN_ENV.length + 1);
    const stat = run ? statOf(p) : null;
    if (run && stat && stat.state !== 'Z' && stat.group > 1) found.set(stat.group, run);
  }
  return [...found].map(([pid, run]) => ({ pid, run }));
}
