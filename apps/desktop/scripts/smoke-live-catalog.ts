/**
 * Read-only smoke test: loads the LIVE production catalog through the desktop's real code path with
 * the bundled production trust, into a throwaway directory, and prints what was accepted.
 *   pnpm exec tsx scripts/smoke-live-catalog.ts [--download]
 * --download additionally fetches each recipe artifact through the verified downloader (plain GETs
 * of the signed origin URLs; nothing is written outside the temp directory).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLED_TRUST_FILE } from '../src/main/catalog-config';
import { configuredCatalog, readCatalogConfig } from '../src/main/signed-catalog';
import { createSignedArtifactDownloader } from '../src/main/apply/signed-download';
import type { ArtifactRef } from '../src/shared/types';

const trustPath = fileURLToPath(new URL('../src/main/catalog-trust.production.json', import.meta.url));
void BUNDLED_TRUST_FILE;
const root = mkdtempSync(join(tmpdir(), 'loadkit-live-catalog-'));
try {
  const trust = readCatalogConfig(trustPath);
  const catalog = configuredCatalog(root, trustPath, async () => [], () => {});
  const refreshed = await catalog.refresh();
  const view = await catalog.read();
  console.log('status', JSON.stringify({ ...view.status, error: view.status.error }));
  console.log('refresh source:', refreshed.status.source, '| catalog origin:', trust.catalogOrigin);
  const artifacts: ArtifactRef[] = [];
  for (const game of view.games) {
    console.log(`game ${game.id} "${game.name}" steam=${game.steamAppId ?? '-'} battlenet=${game.battleNetId ?? '-'} recipes=${game.recipes.length}`);
    for (const recipe of game.recipes) {
      console.log(`  recipe ${recipe.id} (${recipe.catalogRecipeId}) ${recipe.category}/${recipe.riskClass} appliesTo=${recipe.appliesTo.join(',')} automaticApply=${recipe.automaticApply}`);
      recipe.steps.forEach((step, i) => {
        const ref = step.artifact ?? step.prefixExecArtifact;
        if (ref) { artifacts.push(ref); console.log(`    step ${i} ${step.kind}: ${ref.name} <- ${ref.originUrl} sha256=${ref.sha256} signed=${ref.signed?.kind}`); }
        else console.log(`    step ${i} ${step.kind}`);
      });
    }
  }
  if (process.argv.includes('--download')) {
    const download = createSignedArtifactDownloader({ stagingDir: join(root, 'staging'), catalogOrigin: trust.catalogOrigin });
    for (const ref of new Map(artifacts.map(a => [a.sha256, a])).values()) {
      const bytes = await download(ref);
      console.log(`downloaded+verified ${ref.name}: ${bytes.length} bytes`);
    }
  }
  catalog.dispose();
} finally { rmSync(root, { recursive: true, force: true }); }
