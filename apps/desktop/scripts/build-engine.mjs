#!/usr/bin/env node
// Builds loadkit-engine for the Linux package and puts it where the packager's config picks it up
// (build/engine/loadkit-engine). Linked statically against musl, so one binary runs on any distro, whatever glibc it
// has. Run by `pack`, or alone: node scripts/build-engine.mjs
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(app, '..', '..');
const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch];
if (process.platform !== 'linux' || !arch) {
  console.error(`build-engine: the engine is only packaged for Linux, not ${process.platform} ${process.arch}`);
  process.exit(1);
}

const target = `${arch}-unknown-linux-musl`;
const run = (command, args) => execFileSync(command, args, { cwd: repo, stdio: 'inherit' });
run('rustup', ['target', 'add', target]);
run('cargo', ['build', '--release', '--locked', '--package', 'loadkit-engine', '--target', target]);

const out = join(app, 'build', 'engine', 'loadkit-engine');
mkdirSync(dirname(out), { recursive: true });
copyFileSync(join(repo, 'target', target, 'release', 'loadkit-engine'), out);
chmodSync(out, 0o755);
console.log(`build-engine: ${execFileSync(out, ['--version'], { encoding: 'utf8' }).trim()} -> ${out}`);
