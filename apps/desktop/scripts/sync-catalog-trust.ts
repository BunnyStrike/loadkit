/**
 * Regenerates src/main/catalog-trust.production.json (shipped in packaged builds as
 * resources/catalog-trust.json) from docs/hosting/catalog-release-public-config.production.json.
 * Run after any change to that document, from apps/loadkit-desktop: `pnpm exec tsx scripts/sync-catalog-trust.ts`.
 * catalog-config.test.ts fails if the committed file drifts from the document.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveDesktopTrust, serializeDesktopTrust } from '../src/main/catalog-config';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, '../../../docs/hosting/catalog-release-public-config.production.json');
const target = join(here, '../src/main/catalog-trust.production.json');
writeFileSync(target, serializeDesktopTrust(deriveDesktopTrust(JSON.parse(readFileSync(source, 'utf8')))));
console.log(`wrote ${target}`);
