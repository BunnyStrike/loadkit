import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join, sep } from 'node:path';
import { createPushedGames, type PushedGamesDeps } from './pushed-games';

/** The real file system and real processes, as index.ts wires them. */
export function realPushedGames(dir: string, over: Partial<PushedGamesDeps> = {}) {
  return createPushedGames({
    dir, join, dirname, sep,
    fs: {
      ...fs,
      readdirSync: (p: string) => fs.readdirSync(p), realpathSync: (p: string) => fs.realpathSync(p),
      readHead: (p: string, n: number) => fs.readFileSync(p).subarray(0, n),
      readTail: (p: string, n: number) => fs.readFileSync(p).subarray(-n).toString('utf8'),
    },
    spawn: (file, args, o) => spawn(file, args, { cwd: o.cwd, detached: true, stdio: ['ignore', o.logFd, o.logFd] }),
    killGroup: (pid, signal) => { process.kill(-pid, signal); },
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    now: () => 1000, onChanged: () => {}, onLibraryChanged: () => {}, log: () => {},
    ...over,
  });
}
