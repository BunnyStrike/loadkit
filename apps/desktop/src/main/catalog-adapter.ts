import type { CatalogV2, DownloadV2 } from '@rig/catalog/catalog-format-v2';
import type { SignedRecipeLevel } from '@rig/catalog/protocol-trust';
import type { ArtifactRef, GameEntry, RecipeEntry, StepEntry } from '../shared/types';

/**
 * Maps the operator-signed catalog (protocol 3 / schema 2) onto the GameEntry/RecipeEntry shape the
 * rest of the app was built around for the legacy games feed, so the library join, the details
 * screens and the apply engine need no second code path.
 *
 * What is carried over unchanged: names, store ids, prose, steps, appliesTo, provenance,
 * verifiedOn and qualification. What is translated:
 *   game.id            slug (the legacy `id`; the catalog UUID is kept on readOnlyCatalog only for seeds)
 *   recipe.id          slug (the legacy `id`: journal records, revert state and UI preferences key on it);
 *                      the catalog UUID moves to `catalogRecipeId`
 *   intro/prerequisites/caveats  -> introText/prerequisitesText/caveatsText ('' means absent)
 *   step artifact pins -> ArtifactRef resolved from the recipe's signed `downloads`
 *   prefix-dependency depComponents {value}[] -> string[]
 *   prefix-exec working dir {unresolved-instruction,text} -> the placeholder text; null args/dir omitted
 *   archive artifactDest '' -> omitted (the legacy feed omitted it; both mean "the install dir")
 * What the signed schema does NOT carry, and is therefore left absent rather than invented:
 *   GameEntry.art, GameEntry.appleSilicon, and, for catalogs published before descriptors carried
 *   them (version 2), ArtifactRef.mutates / ArtifactRef.undo (the destructive-change warning) and a
 *   human artifact name (the file name from the signed URL is shown instead).
 * Newer descriptors carry name, mutates ([{path,condition}]) and undo; they map straight onto the
 * ArtifactRef fields the legacy feed filled, so the XTEAther / MarkerPatch warnings render again.
 * Every recipe is marked automaticApply:false, matching the signed policy, unless a signed trust level for this
 * exact release says it is official or verified. `levels` is keyed by the catalog's recipe UUID.
 */
type Json<T> = T extends readonly (infer V)[] ? Json<V>[] : T extends object ? { -readonly [K in keyof T]: Json<T[K]> } : T;
type SignedRecipe = Json<CatalogV2['games'][number]['recipes'][number]>;
type SignedStep = SignedRecipe['steps'][number];

const pinKey = (pin: { id: string; revision: number }) => `${pin.id}:${pin.revision}`;
const clone = <T>(value: T): Json<T> => structuredClone(value) as Json<T>;

function fileName(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    return last || 'Catalog download';
  } catch { return 'Catalog download'; }
}

/** name/mutates/undo only when the signed descriptor carries them. */
function safetyFields(d: Json<DownloadV2>, fallbackName: string) {
  return {
    name: d.name ?? fallbackName,
    ...(d.mutates !== undefined ? { mutates: d.mutates.map(m => ({ path: m.path, ...(m.condition !== null ? { condition: m.condition } : {}) })) } : {}),
    ...(d.undo !== undefined && d.undo !== null ? { undo: d.undo } : {}),
  };
}

/** The signed descriptor, as the ArtifactRef the apply engine and renderer already understand. */
export function artifactRefFor(download: Json<DownloadV2>, catalogOrigin: string): ArtifactRef {
  if ('kind' in download && download.kind === 'origin') {
    return { ...safetyFields(download, fileName(download.originUrl)), originUrl: download.originUrl, sha256: download.sha256,
      signed: { kind: 'origin', artifact: { ...download.artifact }, ...(download.byteLength !== undefined ? { byteLength: download.byteLength } : {}) } };
  }
  const hosted = download as Extract<Json<DownloadV2>, { downloadPath: string }>;
  const url = new URL(hosted.downloadPath, catalogOrigin).href;
  return { ...safetyFields(hosted, 'Catalog download'), originUrl: url, hostedUrl: url, sha256: hosted.sha256,
    signed: { kind: 'hosted', artifact: { ...hosted.artifact }, deliveryId: hosted.deliveryId, downloadPath: hosted.downloadPath, byteLength: hosted.byteLength } };
}

function adaptStep(step: SignedStep, refs: Map<string, ArtifactRef>): StepEntry | null {
  const out: Record<string, unknown> = clone(step);
  const resolve = (pin: { id: string; revision: number }) => {
    const ref = refs.get(pinKey(pin));
    return ref ? structuredClone(ref) : null;
  };
  if (step.kind === 'prefix-dependency') out.depComponents = step.depComponents.map(c => c.value);
  if (step.kind === 'artifact' || step.kind === 'archive') {
    const ref = resolve(step.artifact);
    if (!ref) return null;
    out.artifact = ref;
    if (step.kind === 'archive' && (step.artifactDest === '' || step.artifactDest === '.')) delete out.artifactDest;
  }
  if (step.kind === 'prefix-exec') {
    const ref = resolve(step.prefixExecArtifact);
    if (!ref) return null;
    out.prefixExecArtifact = ref;
    if (step.prefixExecArgs === null) delete out.prefixExecArgs;
    const dir = step.prefixExecWorkingDir;
    if (dir === null) delete out.prefixExecWorkingDir;
    else if (typeof dir === 'object') out.prefixExecWorkingDir = dir.text;
  }
  return out as unknown as StepEntry;
}

function adaptRecipe(recipe: SignedRecipe, catalogOrigin: string, level: SignedRecipeLevel | undefined): RecipeEntry | null {
  const refs = new Map(recipe.downloads.map(d => [pinKey(d.artifact), artifactRefFor(d, catalogOrigin)]));
  const steps: StepEntry[] = [];
  for (const step of recipe.steps) {
    const adapted = adaptStep(step, refs);
    // A step whose download is missing cannot be shown or applied faithfully; withhold the recipe.
    if (!adapted) return null;
    steps.push(adapted);
  }
  return {
    qualification: clone(recipe.qualification), id: recipe.slug, catalogRecipeId: recipe.id, title: recipe.title,
    category: recipe.category, riskClass: recipe.riskClass,
    ...(recipe.problem ? { problem: recipe.problem } : {}),
    ...(recipe.prerequisites ? { prerequisitesText: recipe.prerequisites } : {}),
    ...(recipe.intro ? { introText: recipe.intro } : {}),
    ...(recipe.caveats ? { caveatsText: recipe.caveats } : {}),
    steps, appliesTo: [...recipe.appliesTo], provenance: clone(recipe.provenance), verifiedOn: clone(recipe.verifiedOn),
    ...(level ? { trust: level } : { automaticApply: false as const }),
  };
}

export function adaptCatalog(catalog: CatalogV2, catalogOrigin: string, levels: ReadonlyMap<string, SignedRecipeLevel> = new Map()): GameEntry[] {
  return catalog.games.map((game): GameEntry => ({
    id: game.slug, name: game.name, art: {},
    ...(game.summary ? { summary: game.summary } : {}),
    ...(game.steamAppId ? { steamAppId: game.steamAppId } : {}),
    ...(game.epicId ? { epicId: game.epicId } : {}),
    ...(game.gogId ? { gogId: game.gogId } : {}),
    ...(game.battleNetId ? { battleNetId: game.battleNetId } : {}),
    recipes: game.recipes.map(r => adaptRecipe(clone(r), catalogOrigin, levels.get(r.id))).filter((r): r is RecipeEntry => r !== null),
  }));
}
