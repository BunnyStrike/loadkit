#!/usr/bin/env node
// Usage: node scripts/assert-packaged-electron.mjs <unpacked-app-dir>...
// Fails unless each packaged app (linux-unpacked / win-unpacked dir, or a mac .app) contains
// exactly the Electron pinned in package.json AND resources/catalog-trust.json byte-for-byte equal
// to src/main/catalog-trust.production.json (packaged builds ignore any trust override, so a
// missing or different file would ship a wrong or absent trust root). A Linux app must also carry loadkit-engine.
// Guards against Electron download overrides (e.g. an .npmrc mirror pin).
import { readFileSync } from 'node:fs';
import { assertPackagedCatalogTrust, assertPackagedElectron, assertPackagedEngine } from './packaged-electron.mjs';

const want = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).devDependencies.electron;
const trust = readFileSync(new URL('../src/main/catalog-trust.production.json', import.meta.url));
try {
  assertPackagedElectron(process.argv.slice(2), want);
  assertPackagedCatalogTrust(process.argv.slice(2), trust);
  assertPackagedEngine(process.argv.slice(2));
} catch (err) {
  console.error(`assert-packaged-electron: ${err.message}`);
  process.exit(1);
}
console.log(`packaged Electron ${want} and catalog trust OK: ${process.argv.slice(2).join(', ')}`);
