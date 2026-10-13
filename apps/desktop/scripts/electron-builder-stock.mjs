#!/usr/bin/env node
// Runs electron-builder with any Electron download overrides (npm_config_electron_*, e.g. from
// an .npmrc mirror pin) stripped, so the packaged app contains the Electron pinned in
// package.json. Every pack path must go through this wrapper; a test enforces it.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { stockElectronEnv } from './packaged-electron.mjs';

// electron-builder picks its dependency collector from npm_config_user_agent. Run outside pnpm
// (bare `node scripts/...`) it falls back to npm, cannot resolve pnpm's layout and packs an app
// with NO runtime dependencies, which dies at launch on `Cannot find package 'electron-updater'`.
if (!/^pnpm\//.test(process.env.npm_config_user_agent ?? '')) {
  console.error('electron-builder-stock: run through pnpm (a package script or `pnpm exec`), not bare node');
  process.exit(1);
}
const cli = createRequire(import.meta.url).resolve('electron-builder/cli.js');
const r = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { stdio: 'inherit', env: stockElectronEnv(process.env) });
process.exit(r.status ?? 1);
