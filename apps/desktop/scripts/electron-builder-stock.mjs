#!/usr/bin/env node
// Runs electron-builder with the Electron download overrides from .npmrc stripped, so the
// packaged app contains the Electron pinned in package.json (not castLabs 33.2.1, which has
// no node:sqlite). Every pack path must go through this wrapper; a test enforces it.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { stockElectronEnv } from './packaged-electron.mjs';

const cli = createRequire(import.meta.url).resolve('electron-builder/cli.js');
const r = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { stdio: 'inherit', env: stockElectronEnv(process.env) });
process.exit(r.status ?? 1);
