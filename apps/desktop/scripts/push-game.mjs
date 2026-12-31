#!/usr/bin/env node
// Push your own game to a device running Loadkit, and play, stop or read it from here (LOAD-181).
// Needs only Node, ssh and rsync, so this one file can be copied into a game's repository.
// See apps/desktop/PUSH-GAMES.md.
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

// These match src/main/developer/tools/pushed-games.ts. Everything that reaches the remote shell passes one of them.
const GAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const TRACK_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
const HOST_RE = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*$/;
const INBOX_RE = /^[A-Za-z0-9_@./+-]+$/;
// Relative to the home folder, where an SSH session starts.
const DEFAULT_INBOX = '.config/@novalite/loadkit-desktop/developer/inbox';

const USAGE = `Usage:
  push-game.mjs push --to deck@steamdeck --game my-game --dir build/linux --exec MyGame.x86_64
                     [--track dev] [--name "My Game"] [--notes "..."] [--arg=--flag]... [--play]
  push-game.mjs list --to deck@steamdeck
  push-game.mjs play --to deck@steamdeck --game my-game [--track beta]
  push-game.mjs stop --to deck@steamdeck --game my-game
  push-game.mjs log  --to deck@steamdeck --game my-game

Options:
  --port 2222     the SSH port (2222 for Loadkit's own LAN access, 22 otherwise)
  --inbox <path>  Loadkit's inbox on the device, if it isn't in the usual place

On the device: Settings > Developer > Push builds. list, play, stop and log also need Agent control.
Every command prints JSON and exits with 0 when it worked.`;

class Refusal extends Error {}
const need = (ok, message) => { if (!ok) throw new Refusal(message); };

const stampOf = date => date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** UTC time and the commit, so builds sort by age and can be traced back. Always later than the
 *  game's newest build on the device, even when this computer's clock is behind: the newest one is played. */
export function buildId(now, commit, newest) {
  let stamp = stampOf(now);
  const m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(newest ?? '');
  if (m && m[0] >= stamp) {
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    need(!Number.isNaN(t), `The device has a build with an impossible date: ${newest}`);
    stamp = stampOf(new Date(t + 1000));
  }
  return /^[A-Za-z0-9]{1,40}$/.test(commit ?? '') ? `${stamp}-${commit}` : stamp;
}

function parse(argv) {
  const { values: v, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      to: { type: 'string' }, game: { type: 'string' }, track: { type: 'string' }, dir: { type: 'string' }, exec: { type: 'string' },
      name: { type: 'string' }, notes: { type: 'string' }, arg: { type: 'string', multiple: true }, play: { type: 'boolean' },
      port: { type: 'string' }, inbox: { type: 'string' }, help: { type: 'boolean' },
    },
  });
  const command = positionals[0];
  if (v.help || !command) return { command: 'help' };
  need(['push', 'list', 'play', 'stop', 'log'].includes(command) && positionals.length === 1, `Unknown command: ${positionals.join(' ')}`);
  need(v.to && HOST_RE.test(v.to), '--to needs a host, such as deck@steamdeck');
  need(!v.port || (/^\d{1,5}$/.test(v.port) && +v.port > 0 && +v.port < 65536), '--port must be a port number');
  need(!v.inbox || (INBOX_RE.test(v.inbox) && !v.inbox.startsWith('-')), '--inbox can only use letters, digits and @ . / _ + -');
  if (command !== 'list') need(v.game && GAME_RE.test(v.game), '--game needs a short id: lowercase letters, digits and dashes');
  need(v.track === undefined || TRACK_RE.test(v.track), '--track can only use lowercase letters, digits and dashes');
  return { ...v, command };
}

const sshArgs = o => ['-o', 'ConnectTimeout=15', ...(o.port ? ['-p', o.port] : [])];

function run(file, args, input) {
  const r = spawnSync(file, args, { input, encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Refusal(r.error.code === 'ENOENT' ? `${file} is not installed on this computer.` : `${file}: ${r.error.message}`);
  return r;
}
function remote(o, script, input) {
  const r = run('ssh', [...sshArgs(o), o.to, script], input);
  need(r.status !== 255, `Couldn't connect to ${o.to}: ${r.stderr.trim()}`);
  return r;
}

/** One request to Loadkit's agent socket, made on the device. The token never leaves it. */
function agent(o, method, path, body) {
  const script = [
    'd="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/loadkit"',
    '[ -S "$d/agent.sock" ] || exit 7',
    `curl -sS --max-time 30 --unix-socket "$d/agent.sock" -X ${method} -H "Authorization: Bearer $(cat "$d/agent.token")" ${body ? '--data-binary @- ' : ''}'http://agent${path}'`,
  ].join('; ');
  const r = remote(o, script, body ? JSON.stringify(body) : undefined);
  need(r.status !== 7, 'Turn on Agent control in Loadkit on the device (Settings > Developer), and leave Loadkit open.');
  need(r.status === 0, `Loadkit didn't answer: ${r.stderr.trim()}`);
  let answer;
  try { answer = JSON.parse(r.stdout); } catch { throw new Refusal("Loadkit's answer wasn't valid."); }
  need(answer.error !== 'Unknown endpoint', 'The Loadkit on the device is too old for this. Update it first.');
  need(answer.ok === true, answer.error ?? 'Loadkit refused.');
  return answer;
}

function commitOf(dir) {
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  const head = git('rev-parse', '--short', 'HEAD');
  return head.status === 0 ? head.stdout.trim() : undefined;
}

/** The device's own checks (parseManifest, execProblem), made here first so a build it would refuse is never sent. */
function checkBuild(o) {
  const file = join(o.dir, o.exec);
  need(statSync(file, { throwIfNoEntry: false })?.isFile(), `${o.exec} isn't a file in ${o.dir}`);
  need(realpathSync(file).startsWith(realpathSync(o.dir) + sep), `${o.exec} links to a file outside ${o.dir}`);
  const head = Buffer.alloc(4);
  const fd = openSync(file, 'r');
  try { readSync(fd, head, 0, 4, 0); } finally { closeSync(fd); }
  need(head.toString('latin1', 0, 2) !== 'MZ', 'This is a Windows build. Loadkit can only run pushed Linux builds for now.');
  need(head.toString('latin1') === '\x7fELF' || head.toString('latin1', 0, 2) === '#!', `${o.exec} isn't a Linux program or script.`);
  const args = o.arg ?? [];
  need(o.exec.length <= 512, '--exec is too long');
  need(o.name === undefined || (o.name.trim() && o.name.length <= 80), '--name can be up to 80 characters');
  need(args.length <= 50 && args.every(a => a.length <= 1000), 'Use at most 50 --arg options of up to 1000 characters each');
}

function push(o) {
  need(o.dir && statSync(o.dir, { throwIfNoEntry: false })?.isDirectory(), '--dir needs the folder that holds the exported game');
  need(o.exec && !o.exec.startsWith('/') && !o.exec.split(/[\\/]/).includes('..'), '--exec needs the file to start, relative to --dir');
  checkBuild(o);
  const track = o.track ?? 'dev';
  const dir = resolve(o.dir);
  const uploading = `.uploading-${stampOf(new Date())}-${process.pid}`;
  const inbox = (o.inbox ?? DEFAULT_INBOX).replace(/\/+$/, '');
  const trackDir = `${inbox}/games/${o.game}/${track}`;
  const upload = `${trackDir}/${uploading}`;
  const manifest = { format: 1, name: o.name ?? o.game, exec: o.exec, args: o.arg ?? [], ...(o.notes ? { notes: o.notes } : {}) };
  need(Buffer.byteLength(JSON.stringify(manifest)) <= 16 * 1024, 'The name, notes and start options are too long together');

  // Start from the newest build already there, so rsync only sends what changed. The old build is
  // copied, never linked: a game that writes next to itself must not change another build.
  // The inbox itself is made by Loadkit when the tool is turned on, so its absence means it is off.
  const prepared = remote(o, [
    `[ -d '${inbox}' ] || exit 7`,
    'umask 077',
    `mkdir -p '${trackDir}' && cd '${trackDir}' || exit 1`,
    // What an interrupted push left behind, once it is a day old.
    "find . -maxdepth 1 -name '.uploading-*' -mtime +0 -exec rm -rf {} +",
    `mkdir '${uploading}' || exit 1`,
    "prev=$(ls -1 | grep -E '^[0-9]{8}-[0-9]{6}' | sort | tail -n 1)",
    `if [ -n "$prev" ] && [ -d "$prev/files" ]; then cp -a --reflink=auto "$prev/files" '${uploading}/files' 2>/dev/null || cp -a "$prev/files" '${uploading}/files'; else mkdir '${uploading}/files'; fi || exit 1`,
    // Across every track: a device that follows none plays the track with the newest build.
    `echo "newest=$(find .. -mindepth 2 -maxdepth 2 -type d | sed 's|.*/||' | grep -E '^[0-9]{8}-[0-9]{6}' | sort | tail -n 1)"`,
  ].join('\n'));
  need(prepared.status !== 7, 'Turn on Push builds in Loadkit on the device first (Settings > Developer).');
  need(prepared.status === 0, `Couldn't prepare the upload: ${prepared.stderr.trim()}`);
  const build = buildId(new Date(), commitOf(dir), /^newest=(.+)$/m.exec(prepared.stdout)?.[1]);
  try {
    const sent = run('rsync', ['-a', '--delete', '-e', ['ssh', ...sshArgs(o)].join(' '), `${dir}/`, `${o.to}:${upload}/files/`]);
    need(sent.status === 0, `The upload failed: ${sent.stderr.trim()}`);
    // The rename is what makes the build visible to Loadkit, so it never sees half of one.
    const done = remote(o, `umask 077; cat > '${upload}/loadkit-game.json' && [ ! -e '${trackDir}/${build}' ] && mv '${upload}' '${trackDir}/${build}'`, JSON.stringify(manifest));
    need(done.status === 0, `Couldn't finish the upload: ${done.stderr.trim()}`);
  } catch (e) {
    try { remote(o, `rm -rf '${upload}'`); } catch { /* the next push clears it */ }
    throw e;
  }
  const pushed = { ok: true, game: o.game, track, build };
  if (!o.play) return pushed;
  try { agent(o, 'POST', '/v1/games/play', { game: o.game, track, build }); } catch (e) {
    throw new Refusal(`Pushed ${build} to ${track}, but couldn't start it: ${e.message}`);
  }
  return { ...pushed, playing: true };
}

export function main(argv) {
  const o = parse(argv);
  switch (o.command) {
    case 'help': return USAGE;
    case 'push': return push(o);
    case 'list': return agent(o, 'GET', '/v1/games');
    case 'play': return agent(o, 'POST', '/v1/games/play', { game: o.game, ...(o.track ? { track: o.track } : {}) });
    case 'stop': return agent(o, 'POST', '/v1/games/stop', { game: o.game });
    case 'log': return agent(o, 'GET', `/v1/games/log?game=${o.game}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const out = main(process.argv.slice(2));
    console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
  } catch (e) {
    // parseArgs throws a TypeError with a readable message for an unknown option.
    console.log(JSON.stringify({ ok: false, error: e.message }, null, 2));
    process.exitCode = 1;
  }
}
