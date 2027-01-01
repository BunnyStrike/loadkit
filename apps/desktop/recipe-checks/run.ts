// Runs checks 1 to 5 on every recipe in a catalog file and returns the report the signer needs.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import initSqlJs from 'sql.js';
import { parseCatalogV2, type CatalogV2 } from '@rig/catalog/catalog-format-v2';
import { recipeCheckReportSchema, type RecipeCheckReport, type RecipeCheckResult } from '@rig/catalog/recipe-check-report';
import { validateSqliteV2 } from '@rig/catalog/sqlite-format-v2';
import { createSignedArtifactDownloader } from '../src/main/apply/signed-download';
import { readZip } from '../src/main/apply/zip';
import { adaptCatalog, artifactRefFor } from '../src/main/catalog-adapter';
import type { ArtifactRef } from '../src/shared/types';
import { linkStates } from './links';
import { lintRecipe, recipeLinks, type CatalogRecipe, type Findings, type LinkState } from './lint';
import { checkPermissions } from './permissions';
import { applyAndRevert } from './sandbox';
import { clamScanner, type Scan } from './scanner';

export interface CheckDeps {
  now?: Date;
  links?: (urls: Iterable<string>) => Promise<Map<string, LinkState>>;
  download?: (artifact: ArtifactRef) => Promise<Buffer>;
  scanner?: () => Promise<Scan>;
}
const CATALOG_ORIGIN = 'https://dl.getloadkit.com';
const MAX_LINES = 200;
const NOT_RUN: RecipeCheckResult = { status: 'not-run', problems: [], warnings: [] };
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const bounded = (lines: string[]) => lines.slice(0, MAX_LINES).map((line) => line.slice(0, 2000));
const settle = ({ problems, warnings }: Findings): RecipeCheckResult =>
  ({ status: problems.length ? 'fail' : 'pass', problems: bounded(problems), warnings: bounded(warnings) });

function schemaProblems(error: unknown): string[] {
  const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] })?.issues;
  return Array.isArray(issues) ? issues.map((i) => `${i.path.map(String).join('.') || 'catalog'}: ${i.message}`) : [reasonOf(error)];
}

/** Check 1. A release candidate is SQLite; a recipe being written is easier to keep as JSON. Both are strict. */
export async function readCatalog(bytes: Uint8Array): Promise<CatalogV2> {
  if (Buffer.from(bytes.subarray(0, 16)).toString('latin1') !== 'SQLite format 3\0') {
    const json = Buffer.from(bytes).toString('utf8');
    const version = (JSON.parse(json) as { schemaVersion?: unknown } | null)?.schemaVersion;
    if (version !== 2) throw new Error(version === undefined ? 'the file does not declare a format version (schemaVersion)' : `format version ${JSON.stringify(version)} is not supported; this tool checks version 2`);
    return parseCatalogV2(json);
  }
  const require = createRequire(import.meta.url);
  const SQL = await initSqlJs({ locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm') });
  const db = new SQL.Database(bytes);
  let version: number;
  try { version = Number(db.exec("SELECT value FROM metadata WHERE key='version'")[0]?.values[0]?.[0]); } finally { db.close(); }
  return validateSqliteV2(SQL, bytes, version);
}

/** Check 4: the hash and size limit (enforced by the app's own downloader), then the malware scan. */
async function checkFiles(recipe: CatalogRecipe, download: (a: ArtifactRef) => Promise<Buffer>, scan: () => Promise<Scan>, staging: string): Promise<Findings> {
  const problems: string[] = [], warnings: string[] = [];
  const unpacked = new Set(recipe.steps.flatMap((s) => (s.kind === 'archive' ? [`${s.artifact.id}:${s.artifact.revision}`] : [])));
  for (const d of recipe.downloads) {
    const ref = artifactRefFor(d, CATALOG_ORIGIN), dir = mkdtempSync(join(staging, 'scan-'));
    if (d.byteLength === undefined) warnings.push(`${ref.name} has no pinned size`);
    try {
      const bytes = await download(ref), names = new Map<string, string>();
      const add = (name: string, data: Buffer) => {
        const path = join(realpathSync(dir), randomUUID());
        writeFileSync(path, data, { mode: 0o600 });
        names.set(path, name);
      };
      add(ref.name, bytes);
      // A scanner can read a zip differently from the app and miss a file the app would install. So what the
      // app's own reader gets out of it is scanned too, under made-up names. An empty file has nothing to scan.
      if (unpacked.has(`${d.artifact.id}:${d.artifact.revision}`)) {
        const files = readZip(bytes).filter((entry) => !entry.isDirectory);
        if (!files.length) problems.push(`${ref.name}: the archive has no files in it`);
        for (const entry of files) if (entry.data.length) add(`${ref.name}, ${entry.name}`, entry.data);
      }
      for (const [path, found] of await (await scan())([...names.keys()])) problems.push(`${names.get(path)}: the malware scan found ${found}`);
    } catch (error) { problems.push(`${ref.name}: ${reasonOf(error)}`); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return { problems, warnings };
}

export async function checkCatalog(bytes: Uint8Array, deps: CheckDeps = {}): Promise<RecipeCheckReport> {
  const now = deps.now ?? new Date();
  const base = { reportVersion: 1 as const, inputSha256: createHash('sha256').update(bytes).digest('hex'), checkedAt: now.toISOString() };
  let catalog: CatalogV2;
  try { catalog = await readCatalog(bytes); }
  catch (error) { return recipeCheckReportSchema.parse({ ...base, catalogProblems: bounded(schemaProblems(error)), recipes: [] }); }

  const staging = mkdtempSync(join(tmpdir(), 'loadkit-recipe-files-'));
  try {
    const fetchVerified = deps.download ?? createSignedArtifactDownloader({ stagingDir: staging, catalogOrigin: CATALOG_ORIGIN });
    // One download per file however many steps and test folders use it. A failure is not remembered.
    const cache = new Map<string, Buffer>();
    const download = async (artifact: ArtifactRef) => {
      const key = `${artifact.originUrl}|${artifact.sha256}`, bytes = cache.get(key) ?? await fetchVerified(artifact);
      cache.set(key, bytes);
      return bytes;
    };
    let scanner: Promise<Scan> | undefined;
    const scan = () => (scanner ??= (deps.scanner ?? clamScanner)());
    const links = await (deps.links ?? linkStates)(catalog.games.flatMap((g) => g.recipes.flatMap(recipeLinks)));
    const entries = new Map(adaptCatalog(catalog, CATALOG_ORIGIN).flatMap((g) => g.recipes.map((r) => [r.catalogRecipeId, r] as const)));

    const recipes: RecipeCheckReport['recipes'] = [];
    for (const game of catalog.games) for (const recipe of game.recipes) {
      const files = settle(await checkFiles(recipe, download, scan, staging));
      let permissions = NOT_RUN, applyRevert = NOT_RUN;
      // Files that failed are never put into a test folder.
      if (files.status === 'pass') {
        const entry = entries.get(recipe.id);
        const run = entry ? await applyAndRevert(entry, download) : { problems: ['the app cannot show this recipe'], warnings: [], placed: [] };
        applyRevert = settle(run);
        permissions = settle(checkPermissions(recipe, run.placed));
      }
      recipes.push({ id: recipe.id, game: game.name, title: recipe.title, deviceRun: 'waiting',
        checks: { schema: settle({ problems: [], warnings: [] }), lint: settle(lintRecipe(recipe, links, now)), permissions, files, 'apply-revert': applyRevert } });
      cache.clear();
    }
    return recipeCheckReportSchema.parse({ ...base, catalogProblems: [], recipes });
  } finally { rmSync(staging, { recursive: true, force: true }); }
}
