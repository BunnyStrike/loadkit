/**
 * Regenerate the bundled offline catalog (`src/renderer/catalog/seed.json`) from the LIVE
 * published catalog, so the shipped bundle can never contain something the backend would not
 * serve. See src/main/catalog-seed.ts for why each refusal exists.
 *
 * Run before cutting a release (see the release runbook). Deliberately NOT part of `pack:linux`: the build
 * runs in Docker and a network hiccup would then fail the release itself, or worse, quietly
 * bake an outage into the bundle. This is an explicit, reviewable step whose diff you read.
 *
 *   pnpm --filter @novalite/loadkit-desktop refresh-seed          # writes if it changed
 *   pnpm --filter @novalite/loadkit-desktop refresh-seed --check  # exits 1 if stale, writes nothing
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideSeed, seedDiff } from '../src/main/catalog-seed';

const CATALOG_URL = process.env.LOADKIT_CATALOG_URL ?? 'https://api.getloadkit.com/api/v1/catalog';
// ESM: no __dirname. Resolve relative to this file so the script works from any cwd.
const SEED_PATH = join(dirname(fileURLToPath(import.meta.url)), '../src/renderer/catalog/seed.json');

async function main(): Promise<void> {
  const check = process.argv.includes('--check');

  const res = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    console.error(`✗ catalog fetch failed (${res.status}) — seed NOT changed`);
    process.exit(1);
  }
  const decision = decideSeed(await res.json());
  if (!decision.ok) {
    console.error(`✗ ${decision.reason} — seed NOT changed`);
    process.exit(1);
  }

  const before = JSON.parse(readFileSync(SEED_PATH, 'utf-8')) as unknown[];
  const { added, removed } = seedDiff(before, decision.entries);
  const next = `${JSON.stringify(decision.entries, null, 2)}\n`;
  const unchanged = next === readFileSync(SEED_PATH, 'utf-8');

  if (unchanged) {
    console.log(`✓ seed already matches the published catalog (${decision.entries.length} apps)`);
    process.exit(0);
  }
  if (added.length) console.log(`  + ${added.join(', ')}`);
  if (removed.length) console.log(`  - ${removed.join(', ')}`);

  if (check) {
    console.error('✗ bundled seed is STALE against the published catalog — run refresh-seed and commit');
    process.exit(1);
  }
  writeFileSync(SEED_PATH, next);
  console.log(`✓ seed rewritten from the published catalog: ${decision.entries.length} apps. Review the diff, then commit.`);
}

main().catch((err) => {
  console.error('✗ refresh-seed failed — seed NOT changed:', err);
  process.exit(1);
});
