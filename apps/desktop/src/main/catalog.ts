import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import type { AppEntry } from '../shared/types';

// seed.json is bundled next to the renderer output; in dev it lives in src.
function seedPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'seed.json')
    : join(__dirname, '../../src/renderer/catalog/seed.json');
}

export async function loadCatalog(): Promise<AppEntry[]> {
  try {
    const raw = JSON.parse(await readFile(seedPath(), 'utf-8'));
    return Array.isArray(raw) ? (raw as AppEntry[]) : [];
  } catch (err) {
    console.error('[loadkit] failed to read seed catalog', err);
    return [];
  }
}
