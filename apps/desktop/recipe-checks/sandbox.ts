// Check 5: the app's own apply and revert, run for real on a made-up copy of the game folder.
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { applyRecipe, planRecipe, revertRecipe, type ApplyDeps } from '../src/main/apply';
import { verifiedArchiveFiles } from '../src/main/apply/archive';
import { readJournal } from '../src/main/apply/journal';
import type { MachineFacts } from '../src/main/apply/types';
import type { ArtifactRef, RecipeEntry } from '../src/shared/types';

/** One file the recipe put on disk, named the way a person would: `game/…`, `downloads/…`, `prefix/…`. */
export interface Placed { path: string; step: number; kind: string }
export interface SandboxResult { problems: string[]; warnings: string[]; placed: Placed[] }

type Download = (artifact: ArtifactRef) => Promise<Buffer>;
/** The two ways the app applies (its own installs, and everyone else's) over a folder without and with the
 *  files the recipe writes: adding a file and replacing one are undone differently. */
const SCENARIOS = [
  { name: 'on a game folder without these files', existing: false, managed: false },
  { name: 'on a game folder that already has these files', existing: true, managed: false },
  { name: 'on an install LoadKit manages', existing: true, managed: true },
] as const;
const GAME_KEY = 'steam:0';
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** Everything under `root`: files by content and permissions, folders by existing at all. */
export function snapshot(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name), info = lstatSync(path), key = relative(root, path).split(sep).join('/');
      const mode = (info.mode & 0o777).toString(8);
      if (info.isDirectory()) { out.set(`${key}/`, mode); walk(path); }
      else out.set(key, info.isSymbolicLink() ? `link ${readlinkSync(path)}` : `${mode} ${sha256(readFileSync(path))}`);
    }
  };
  walk(root);
  return out;
}

/** What a game's own file could hold before the recipe, valid for the format so the engine edits it. */
function originalContent(format: string | undefined): string {
  if (format === 'json') return '{\n  "loadkitTestSetting": "original"\n}\n';
  return '[Original]\r\nLoadkitTestSetting=original\r\n';
}
/** Native Linux programs and scripts are executable on disk, and undo has to give that back. */
const runsNatively = (path: string) => /(?:\.(?:sh|run|appimage|x86|x86_64)|\/[^./]+)$/i.test(path);

async function runScenario(recipe: RecipeEntry, download: Download, scenario: (typeof SCENARIOS)[number]): Promise<SandboxResult> {
  // The real path: macOS temp folders sit behind a link, and the engine compares resolved paths.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loadkit-recipe-check-')));
  try {
    const world = join(root, 'world'), userDataDir = join(root, 'app-data');
    const facts: MachineFacts = { installDir: join(world, 'game'), downloadsDir: join(world, 'downloads'),
      ...(scenario.managed ? { prefixUserDir: join(world, 'prefix') } : {}) };
    for (const dir of [facts.installDir, facts.downloadsDir!, join(world, 'prefix'), userDataDir]) mkdirSync(dir, { recursive: true });

    // Every write goes through here, so a mistake in the engine cannot reach the real disk either.
    const inside = (path: string) => { if (!path.startsWith(root + sep)) throw new Error('the recipe tried to write outside the test folders'); return path; };
    const read = (path: string) => (existsSync(path) ? readFileSync(path) : null);
    const files = {
      readFile: (p: string) => read(p)?.toString('utf8') ?? null, exists: existsSync, readFileBytes: read,
      writeFile: (p: string, s: string) => writeFileSync(inside(p), s), writeFileBytes: (p: string, b: Buffer) => writeFileSync(inside(p), b),
      deleteFile: (p: string) => rmSync(inside(p), { force: true }), rename: (from: string, to: string) => renameSync(inside(from), inside(to)),
      mkdirSync: (p: string, o: { recursive: boolean }) => { mkdirSync(inside(p), o); },
      removeDirIfEmpty: (p: string) => { try { rmdirSync(inside(p)); } catch { /* not empty */ } },
    };
    const journal = { userDataDir, fs: { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync } };
    const deps: ApplyDeps = { ...files, sha256, journal, gameKey: GAME_KEY, now: () => new Date().toISOString(), downloadVerified: download,
      fetch: () => Promise.reject(new Error('only pinned downloads are allowed')),
      ...(scenario.managed ? { authority: { journalKey: GAME_KEY, beforeWrite: async () => {}, assertCurrent: () => {} } } : {}) };

    const seed = (path: string, content: string) => {
      mkdirSync(dirname(inside(path)), { recursive: true });
      writeFileSync(path, content);
      if (runsNatively(path)) chmodSync(path, 0o755);
    };
    // A setting inside the Windows prefix is only edited once the game has created its file.
    if (scenario.managed) for (const step of recipe.steps)
      if (step.kind === 'config-edit' && step.configPathRoot === 'prefix-userprofile' && step.configFile) seed(join(facts.prefixUserDir!, step.configFile), originalContent(step.configFormat));

    // A setting in a file further down sits in a folder the game already has, with files of its own in it.
    for (const step of recipe.steps) if (step.kind === 'config-edit' && step.configPathRoot === 'install-dir' && step.configFile?.match(/[\\/]/))
      seed(join(facts.installDir, dirname(step.configFile), 'loadkit-test-neighbour.txt'), 'original');

    const plan = planRecipe(recipe, facts, deps);
    // Steps meant to run by themselves that the app would leave to the person instead.
    const warnings = [...plan.manual, ...(plan.waiting ?? [])].filter(({ stepIndex }) => ['config-edit', 'artifact', 'archive'].includes(recipe.steps[stepIndex].kind))
      .map(({ stepIndex, reason }) => `step ${stepIndex + 1} was not tried: ${reason}`);
    if (plan.refused.length) return { problems: plan.refused.map((r) => `step ${r.stepIndex + 1}: ${r.reason}`), warnings: [], placed: [] };
    if (!plan.planned.length) return { problems: [], warnings, placed: [] };

    const placed: Placed[] = [], allowed = new Set<string>();
    const name = (path: string) => relative(world, path).split(sep).join('/');
    for (const change of plan.planned) {
      if (change.kind === 'profile') continue;
      const paths = change.kind === 'archive' ? (await verifiedArchiveFiles(change, deps)).map((f) => f.path) : [change.targetPath];
      for (const path of paths) {
        placed.push({ path: name(path), step: change.stepIndex + 1, kind: change.kind });
        for (let at = name(path), end = ''; at !== '.' && at !== ''; at = dirname(at), end = '/') allowed.add(at + end);
        if (scenario.existing && !existsSync(path))
          seed(path, originalContent(change.kind === 'config-edit' ? recipe.steps[change.stepIndex].configFormat : undefined));
      }
    }

    const before = snapshot(world), problems: string[] = [];
    const applied = await applyRecipe(recipe, facts, deps);
    if (!applied.ok) return { problems: [`apply failed: ${applied.reason}`], warnings: [], placed };
    const after = snapshot(world);
    for (const path of new Set([...before.keys(), ...after.keys()]))
      if (before.get(path) !== after.get(path) && !allowed.has(path)) problems.push(`apply changed ${path}, which no step names`);
    for (const { path, step } of placed) if (!after.has(path)) problems.push(`step ${step} did not write ${path}`);

    if (!(await revertRecipe(recipe.id, deps)).ok) return { problems: [...problems, 'revert was refused'], warnings: [], placed };
    const reverted = snapshot(world);
    for (const path of [...new Set([...before.keys(), ...reverted.keys()])].sort()) {
      const was = before.get(path), is = reverted.get(path);
      if (was === is) continue;
      if (was === undefined) problems.push(`revert left ${path} behind`);
      else if (is === undefined) problems.push(`revert lost ${path}`);
      else problems.push(`revert did not restore ${path}${was.split(' ')[1] === is.split(' ')[1] ? ' (its permissions changed)' : ''}`);
    }
    if (readJournal(journal).length) problems.push('revert left the recipe marked as applied');
    return { problems, warnings, placed };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function applyAndRevert(recipe: RecipeEntry, download: Download): Promise<SandboxResult> {
  const problems = new Set<string>(), placed = new Map<string, Placed>(), notes: string[][] = [];
  for (const scenario of SCENARIOS) {
    let result: SandboxResult;
    try { result = await runScenario(recipe, download, scenario); }
    catch (error) { result = { problems: [error instanceof Error ? error.message : String(error)], warnings: [], placed: [] }; }
    for (const problem of result.problems) problems.add(`${scenario.name}: ${problem}`);
    notes.push(result.warnings);
    for (const p of result.placed) placed.set(`${p.step}:${p.path}`, p);
  }
  return { problems: [...problems], placed: [...placed.values()],
    warnings: [...notes[0].filter((note) => notes.every((list) => list.includes(note))),
      ...(placed.size || problems.size ? [] : ['no step changes a file, so there was nothing to apply or revert'])] };
}
