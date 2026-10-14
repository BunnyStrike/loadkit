import { readFileSync as nodeReadFileSync, readdirSync as nodeReaddirSync } from 'node:fs';

const toPosix = (path: string) => path.replace(/\\/g, '/');
/** Wine reports its Linux files as `Z:\home\me\...`. Map those to `/home/me/...` so a POSIX install-folder
 *  match also sees Wine processes. Quoted paths may contain spaces; unquoted ones end at whitespace. */
export function normaliseCmdline(raw: string): string {
  return raw.replace(/\0/g, ' ').trim()
    .replace(/"[Zz]:(\\[^"]*)"/g, (_m, rest: string) => `"${toPosix(rest)}"`)
    .replace(/(?<![A-Za-z0-9])[Zz]:(\\[^\s"]*)/g, (_m, rest: string) => toPosix(rest));
}

export interface ProcfsDeps {
  platform: NodeJS.Platform;
  readdir(path: string): string[];
  readFile(path: string): string;
}
/** Linux only: numeric /proc entries with a readable cmdline. Anything unreadable is skipped, never thrown. */
export function listProcfsProcesses(deps: ProcfsDeps = { platform: process.platform, readdir: p => nodeReaddirSync(p), readFile: p => nodeReadFileSync(p, 'utf8') }) {
  if (deps.platform !== 'linux') return [];
  let names: string[];
  try { names = deps.readdir('/proc'); } catch { return []; }
  const result: { pid: number; cmdline: string }[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try { result.push({ pid: Number(name), cmdline: normaliseCmdline(deps.readFile(`/proc/${name}/cmdline`)) }); }
    catch { /* the process exited or is not ours to read */ }
  }
  return result;
}
