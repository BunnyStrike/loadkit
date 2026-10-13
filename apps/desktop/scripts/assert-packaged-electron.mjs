#!/usr/bin/env node
// Usage: node scripts/assert-packaged-electron.mjs <unpacked-app-dir>...
// Fails unless each packaged app (linux-unpacked / win-unpacked dir, or a mac .app) contains
// exactly the Electron pinned in package.json. Guards against Electron download overrides (e.g. an .npmrc mirror pin).
import { readFileSync } from 'node:fs';
import { assertPackagedElectron } from './packaged-electron.mjs';

const want = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).devDependencies.electron;
try {
  assertPackagedElectron(process.argv.slice(2), want);
} catch (err) {
  console.error(`assert-packaged-electron: ${err.message}`);
  process.exit(1);
}
console.log(`packaged Electron ${want} OK: ${process.argv.slice(2).join(', ')}`);
